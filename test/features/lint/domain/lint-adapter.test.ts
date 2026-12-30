import { access } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { lintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { target, changes, pair, context } from "./lint-adapter-fixture.js";

describe("lintAdapter", () => {
  it("collects managed JavaScript syntax and recommended-rule observations only from explicit snapshot files", async () => {
    const fixtures = await pair();
    await fixtures.staged.write("src/syntax.js", "export const broken = ;\n");
    await fixtures.staged.write(
      "src/value.js",
      "export const value = missingName;\n",
    );
    await fixtures.staged.write(
      "src/not-requested.txt",
      "const ignored = missingName;\n",
    );
    await fixtures.staged.write(
      "eslint.config.mjs",
      `import { writeFileSync } from "node:fs"; writeFileSync("CONFIG_EXECUTED", "yes"); export default [];`,
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/syntax.js",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
        {
          path: "src/value.js",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    const applicability = await lintAdapter.inspect(run);
    expect(applicability).toMatchObject({
      applies: true,
      requiresBaseline: true,
      targets: [target],
    });
    const collected = await lintAdapter.collect(run);

    expect(collected.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "eslint/parsing-error",
          location: expect.objectContaining({
            file: "src/syntax.js",
            startLine: 1,
          }),
        }),
        expect.objectContaining({
          rule: "no-undef",
          location: expect.objectContaining({
            file: "src/value.js",
            startLine: 1,
          }),
        }),
      ]),
    );
    expect(JSON.stringify(collected)).not.toContain("not-requested.txt");
    await expect(
      access(join(fixtures.staged.root, "CONFIG_EXECUTED")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps existing debt unattributed and attributes only a new changed-line finding", async () => {
    const fixtures = await pair();
    await fixtures.baseline.write(
      "src/value.js",
      "const oldDebt = missingOld;\nexport { oldDebt };\n",
    );
    await fixtures.staged.write(
      "src/value.js",
      "const oldDebt = missingOld;\nconst added = missingNew;\nexport { oldDebt, added };\n",
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.js",
          status: "modified",
          addedRanges: [{ start: 2, end: 2 }],
        },
      ]),
    );

    const collected = await lintAdapter.collect(run);
    const result = await observationCheckResult("lint", collected, run, true);

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([
      expect.objectContaining({
        rule: "no-undef",
        location: expect.objectContaining({ startLine: 2 }),
        attribution: expect.objectContaining({ kind: "range-overlap" }),
      }),
    ]);
    expect(
      result.findings.find((finding) => finding.location?.startLine === 1)
        ?.attribution.staged,
    ).toBe(false);
  });

  it("reads staged snapshots even when an unstaged working-tree edit fixes the issue", async () => {
    const fixtures = await pair();
    await fixtures.baseline.write("src/value.js", "export const value = 1;\n");
    await fixtures.staged.write(
      "src/value.js",
      "export const value = missingName;\n",
    );
    await fixtures.live.write("src/value.js", "export const value = 1;\n");
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.js",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    const collected = await lintAdapter.collect(run);
    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({ rule: "no-undef" }),
    );
  });
});
