import { readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORMATTING_SETTINGS } from "../../../../src/core/configuration/checks/formatting.js";
import { applyFixPlan } from "../../../../src/features/fix/domain/apply-plan.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { prepared } from "./apply-plan-fixture.js";

const SOURCE = "const x=1";

/** Applies a formatting fix while something else touches the same file. */
async function fixWhile(meanwhile: (path: string) => Promise<void>) {
  const fixture = await createInspectionFixture();
  await fixture.write("a.js", SOURCE);
  const path = join(fixture.root, "a.js");
  const plan = prepared(fixture.root, "a.js", SOURCE, [
    {
      kind: "format-file",
      checkId: "formatting",
      file: "a.js",
      findingIds: ["format"],
      severities: ["error"],
      settings: DEFAULT_FORMATTING_SETTINGS,
    },
  ]);
  const result = await applyFixPlan(plan, {
    async formatWorkingSource() {
      await meanwhile(path);
      return "const x = 1;\n";
    },
  });
  const leftovers = (await readdir(fixture.root)).filter((name) =>
    name.startsWith(".zedbee-"),
  );
  expect(leftovers).toEqual([]);
  return { path, result };
}

const notWritten = {
  exitCode: 1,
  appliedFixes: 0,
  changedFiles: [],
  unchangedFiles: ["a.js"],
  issues: [{ kind: "write", file: "a.js" }],
};

describe("saving a file while zedbee fix is working on it", () => {
  it("keeps what an editor wrote into the file", async () => {
    const { path, result } = await fixWhile((file) =>
      writeFile(file, "my new work\n"),
    );
    expect(await readFile(path, "utf8")).toBe("my new work\n");
    expect(result).toMatchObject(notWritten);
  });

  it("keeps a file that an editor replaced, even with the same text", async () => {
    const { path, result } = await fixWhile(async (file) => {
      await writeFile(`${file}.new`, SOURCE);
      await rename(`${file}.new`, file);
    });
    expect(await readFile(path, "utf8")).toBe(SOURCE);
    expect(result).toMatchObject(notWritten);
  });

  it("does not bring back a file that was deleted", async () => {
    const { path, result } = await fixWhile(unlink);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(result).toMatchObject(notWritten);
  });
});
