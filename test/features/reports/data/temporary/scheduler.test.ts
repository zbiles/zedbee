import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { createTemporaryReportStore } from "../../../../../src/features/reports/data/temporary/store.js";
import { fixture, storedState } from "./store-fixture.js";

/** A checkout with one report, registered in the first slot to be visited. */
async function abandonedReport() {
  const { repositoryRoot, temporaryRoot } = await fixture();
  const abandoned = join(dirname(repositoryRoot), "abandoned");
  await mkdir(abandoned);
  let clock = 1_000;
  const store = createTemporaryReportStore({
    temporaryRoot,
    now: () => clock,
  });
  const { reportPath } = await store.maintain({
    repositoryRoot: abandoned,
    maxAgeMs: 100,
    json: "abandoned",
  });
  const report = reportPath!;
  const scheduler = join(dirname(dirname(report)), ".report-scheduler-v1");
  const slots = async () =>
    (await readdir(scheduler)).filter((name) => name.startsWith("slot-"));
  await rename(
    join(scheduler, (await slots())[0]!),
    join(scheduler, "slot-0.json"),
  );
  const cursor = join(scheduler, "cursor.json");
  await writeFile(cursor, "0");
  return {
    report,
    cursor,
    slots,
    abandoned,
    store,
    /** One run in another checkout, once the report has expired. */
    cleanFromElsewhere: async () => {
      clock = 1_200;
      await store.maintain({ repositoryRoot, maxAgeMs: 100 });
    },
  };
}

it("cleans an expired report and frees its slot", async () => {
  const { report, slots, cleanFromElsewhere } = await abandonedReport();
  await cleanFromElsewhere();
  await expect(readFile(report)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await storedState(report)).value.reports).toEqual([]);
  expect(await slots()).toEqual([]);
});

it.each(["", "not json", "-1", "4096", '"0"'])(
  "starts over when the saved position is %j",
  async (position) => {
    const { report, cursor, cleanFromElsewhere } = await abandonedReport();
    await writeFile(cursor, position);
    await cleanFromElsewhere();
    await expect(readFile(report)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(cursor, "utf8")).toBe("64");
  },
);

it("keeps a different file that took the report's name", async () => {
  const { report, slots, cleanFromElsewhere } = await abandonedReport();
  const replacement = join(dirname(report), "replacement");
  await writeFile(replacement, "someone else's");
  await rename(replacement, report);
  await cleanFromElsewhere();
  expect(await readFile(report, "utf8")).toBe("someone else's");
  expect((await storedState(report)).value.reports).toHaveLength(1);
  expect(await slots()).toEqual([]);
});

it("keeps tracking the checkout's other reports", async () => {
  const { report, cursor, store, abandoned, cleanFromElsewhere } =
    await abandonedReport();
  const later = await store.maintain({
    repositoryRoot: abandoned,
    maxAgeMs: 10_000,
    json: "still wanted",
  });
  await writeFile(cursor, "0");
  await cleanFromElsewhere();
  await expect(readFile(report)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(later.reportPath!, "utf8")).toBe("still wanted");
  expect(
    (await storedState(report)).value.reports.map(({ fileName }) => fileName),
  ).toEqual([basename(later.reportPath!)]);
});

it("leaves the report for later when its checkout's records are unreadable", async () => {
  const { report, slots, cleanFromElsewhere } = await abandonedReport();
  await writeFile((await storedState(report)).path, "not json");
  await cleanFromElsewhere();
  expect(await readFile(report, "utf8")).toBe("abandoned");
  expect(await slots()).toEqual(["slot-0.json"]);
});

it("frees the slot of a report its checkout no longer tracks", async () => {
  const { report, slots, cleanFromElsewhere } = await abandonedReport();
  await writeFile(
    (await storedState(report)).path,
    JSON.stringify({ schemaVersion: 2, reports: [] }),
  );
  await cleanFromElsewhere();
  expect(await readFile(report, "utf8")).toBe("abandoned");
  expect(await slots()).toEqual([]);
});

it("frees the slot when the checkout's whole folder is gone", async () => {
  const { report, slots, cleanFromElsewhere } = await abandonedReport();
  await rm(dirname(report), { recursive: true });
  await cleanFromElsewhere();
  expect(await slots()).toEqual([]);
});

it("frees a checkout's own slot once its report is gone", async () => {
  const { report, slots, store, abandoned } = await abandonedReport();
  await unlink(report);
  await store.maintain({ repositoryRoot: abandoned, maxAgeMs: 100 });
  expect(await slots()).toEqual([]);
});
