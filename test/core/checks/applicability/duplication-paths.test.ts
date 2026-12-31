import { relative } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_DUPLICATION_SETTINGS } from "../../../../src/core/configuration/checks/duplication.js";
import { withJscpdReport } from "../../../../src/features/duplication/data/run-jscpd.js";
import { duplicationInputPaths } from "../../../../src/core/checks/applicability/duplication-paths.js";
import { inspectManagedCheck } from "../../../../src/core/checks/applicability/inspect-check.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";

const body =
  "export function calculate(value) {\n" +
  Array.from({ length: 20 }, (_, i) => `const item${i} = value + ${i};\n`).join(
    "",
  ) +
  "return value;\n}\n";

describe("duplication effective inputs", () => {
  it.each(["root", "nested", "both"])(
    "pins explicit-file engine coverage with %s Git ignore files",
    async (mode) => {
      const fixture = await createInspectionFixture();
      await fixture.writeJson("package.json", { name: "synthetic" });
      const files = ["one.ts", "src/two.ts", "src/three.ts", "src/[id].ts"];
      for (const path of files) await fixture.write(path, body);
      await fixture.write(
        ".gitignore",
        mode !== "nested" ? "one.ts\nsrc/two.ts\n" : "",
      );
      await fixture.write(
        "src/.gitignore",
        mode !== "root" ? "three.ts\n" : "",
      );
      const inspection = await inspectRepository(fixture.root);
      const report = await withJscpdReport(
        {
          root: inspection.snapshotRoot,
          files,
          threshold: 5,
          settings: DEFAULT_DUPLICATION_SETTINGS,
          signal: new AbortController().signal,
        },
        (raw) =>
          Promise.resolve(
            raw as {
              statistics: { total: { sources: number } };
              duplicates: {
                firstFile: { name: string };
                secondFile: { name: string };
              }[];
            },
          ),
      );
      const covered = [
        ...new Set(
          report.duplicates
            .flatMap(({ firstFile, secondFile }) => [
              firstFile.name,
              secondFile.name,
            ])
            .map((path) =>
              relative(inspection.snapshotRoot, path).replaceAll("\\", "/"),
            ),
        ),
      ].sort();
      expect(covered).toEqual([...files].sort());
      expect(report.statistics.total.sources).toBe(files.length);
      expect(
        await duplicationInputPaths(inspection, inspection.workspaces[0]!),
      ).toEqual(covered);
    },
  );

  it("schedules a source deletion that can change the duplication ratio", async () => {
    const baseline = await createInspectionFixture();
    const target = await createInspectionFixture();
    for (const fixture of [baseline, target]) {
      await fixture.writeJson("package.json", { name: "synthetic" });
      await fixture.write("remaining.ts", body);
    }
    await baseline.write("removed.ts", "export const value = 1;\n");
    const path = "removed.ts";
    const context = {
      repositoryRoot: target.root,
      baselineInspection: await inspectRepository(baseline.root),
      targetInspection: await inspectRepository(target.root),
      config: resolveConfig({ schemaVersion: 2, profile: "thorough" }),
      changeSet: {
        files: new Map([
          [path, { path, status: "deleted" as const, addedRanges: [] }],
        ]),
        isEmpty: false,
        containsAddedLine: () => false,
      },
    };
    expect(await inspectManagedCheck("duplication", context)).toMatchObject({
      applies: true,
    });
  });
});
