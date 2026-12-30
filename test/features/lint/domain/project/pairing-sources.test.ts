import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { pairingSources } from "../../../../../src/features/lint/domain/project/pairing-sources.js";
import { pairLocationObservations } from "../../../../../src/core/findings/attribution/pair-locations.js";
import type { Observation } from "../../../../../src/core/findings/types.js";
import type { ChangeSet } from "../../../../../src/core/git/change-set.js";

const diagnostic = (file: string, line: number): Observation => ({
  check: "lint",
  rule: "no-undef",
  identity: file,
  severity: "error",
  message: "Unresolved name",
  location: { file, startLine: line, endLine: line },
});

it("reads only files needed to pair shifted existing diagnostics", async () => {
  const baseline = diagnostic("a.js", 1),
    target = diagnostic("a.js", 2);
  const input = {
    baselineDir: "baseline",
    targetDir: "target",
    baselineFiles: ["a.js", "deleted.js"],
    targetFiles: ["a.js", "other.js"],
    baselineObservations: [baseline, diagnostic("deleted.js", 1)],
    targetObservations: [target, target],
    changeSet: {
      files: new Map(),
      isEmpty: true,
      containsAddedLine: () => false,
    } as ChangeSet,
  };
  const read = vi.fn(async (root: string, files: readonly string[]) =>
    Object.fromEntries(
      files.map((file) => [
        file,
        root === "baseline" ? "use(x);\n" : "// moved\nuse(x);\n",
      ]),
    ),
  );
  const sources = await pairingSources(input, read);
  expect(read.mock.calls).toEqual([
    ["baseline", ["a.js"]],
    ["target", ["a.js"]],
  ]);
  const paired = pairLocationObservations(
    { files: sources.baseline, observations: [baseline] },
    { files: sources.target, observations: [target] },
    input.changeSet,
  );
  expect(paired.baselineObservations[0]!.comparisonIdentity).toBe(
    paired.targetObservations[0]!.comparisonIdentity,
  );
  read.mockClear();
  expect(
    await pairingSources({ ...input, targetObservations: [] }, read),
  ).toEqual({ baseline: {}, target: {} });
  expect(read).not.toHaveBeenCalled();
});

it("refuses a pairing source that links out of the snapshot", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "zedbee-pairing-")));
  const changeSet: ChangeSet = {
    files: new Map(),
    isEmpty: true,
    containsAddedLine: () => false,
  };
  try {
    const snapshot = join(base, "snapshot");
    await mkdir(snapshot);
    await writeFile(join(base, "outside.js"), "use(x);\n");
    await symlink(join(base, "outside.js"), join(snapshot, "a.js"));
    await expect(
      pairingSources({
        baselineDir: snapshot,
        targetDir: snapshot,
        baselineFiles: ["a.js"],
        targetFiles: ["a.js"],
        baselineObservations: [diagnostic("a.js", 1)],
        targetObservations: [diagnostic("a.js", 1)],
        changeSet,
      }),
    ).rejects.toThrow();
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

it("waits for the other snapshot reader before reporting a failure", async () => {
  let release!: () => void;
  const delayed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const failure = new Error("read failed");
  let settled = false;
  const work = pairingSources(
    {
      baselineDir: "baseline",
      targetDir: "target",
      baselineFiles: ["a.js"],
      targetFiles: ["a.js"],
      baselineObservations: [diagnostic("a.js", 1)],
      targetObservations: [diagnostic("a.js", 1)],
      changeSet: {
        files: new Map(),
        isEmpty: true,
        containsAddedLine: () => false,
      } as ChangeSet,
    },
    async (root) => {
      if (root === "baseline") throw failure;
      await delayed;
      return { "a.js": "use(x);" };
    },
  );
  const result = work.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(settled).toBe(false);
  release();
  await result;
  await expect(work).rejects.toBe(failure);
});
