import { expect, it } from "vitest";
import { compareObservationSets } from "../../../../src/core/findings/attribution/compare.js";
import { collectStructuralSecurityObservations } from "../../../../src/features/structural-security/domain/collect-observations.js";

const source = (module: string) =>
  `import { exec } from "${module}";\nexport const run = (command: string) =>\n  exec(command);\n`;

const evidence = {
  changedPaths: ["src/a.ts"],
  changedEntityIdentities: [],
  repositoryDelta: false,
  addedRanges: [{ file: "src/a.ts", start: 1, end: 1 }],
};

it("reports an unsafe call that only a changed import makes unsafe", () => {
  const before = collectStructuralSecurityObservations(
    "src/a.ts",
    source("./safe.js"),
  );
  const after = collectStructuralSecurityObservations(
    "src/a.ts",
    source("node:child_process"),
  );
  expect(before).toEqual([]);

  const [found] = compareObservationSets(before, after, {
    ...evidence,
    fileDelta: true,
  });
  expect(found?.location?.startLine).toBe(3);
  expect(found?.attribution).toMatchObject({
    kind: "baseline-comparison",
    staged: true,
  });
});

it("does not blame a change for problems in files it left alone", () => {
  const after = collectStructuralSecurityObservations(
    "src/other.ts",
    source("node:child_process"),
  );
  const [found] = compareObservationSets([], after, {
    ...evidence,
    fileDelta: true,
  });
  expect(found?.attribution.staged).toBe(false);
});
