import { expect, it } from "vitest";
import { sanitizeCoverageEvidence } from "../../../../src/core/findings/coverage-evidence.js";
import { sanitizeCheckResult } from "../../../../src/core/checks/results/sanitize-result.js";
import { omitSourceExcerpts } from "../../../../src/features/scan/domain/source-excerpts.js";
import { sanitizeCacheableObservationSet } from "../../../../src/core/checks/cache/store.js";
import { validateAnalyzerResult } from "../../../../src/features/check-engine/data/runner/protocol.js";

it("bounds and carries safe coverage through result copies without persisting it", () => {
  const evidence = sanitizeCoverageEvidence({
    kind: "selected",
    paths: Array.from({ length: 12 }, (_, i) => `src/${i}.ts`),
    total: 12,
  });
  expect(evidence.paths).toHaveLength(10);
  expect(evidence.total).toBe(12);
  const result = sanitizeCheckResult({
    checkId: "lint",
    status: "completed",
    durationMs: 0,
    findings: [],
    coverageEvidence: evidence,
  });
  expect(omitSourceExcerpts([result])[0]?.coverageEvidence).toEqual(evidence);
  const cached = sanitizeCacheableObservationSet({
    checkId: "cyclomaticComplexity",
    target: { id: "root", kind: "repository", relativeRoot: "." },
    baselineObservations: [],
    targetObservations: [],
    coverageEvidence: evidence,
  });
  expect(cached).not.toHaveProperty("coverageEvidence");
  expect(
    sanitizeCoverageEvidence({
      kind: "selected",
      paths: ["../secret", "a\\b", "ok.ts"],
      total: 3,
    }).paths,
  ).toEqual(["ok.ts"]);
});

it("retains bounded coverage on a cold worker result and accepts older results", () => {
  const target = { id: ".", kind: "repository" as const, relativeRoot: "." };
  const request = {
    operation: "collect",
    checkId: "reactCorrectness",
    context: { target },
  } as Parameters<typeof validateAnalyzerResult>[0];
  const observations = {
    checkId: "reactCorrectness",
    target,
    baselineObservations: [],
    targetObservations: [],
  };
  const evidence = {
    kind: "selected" as const,
    paths: ["a.ts", "../unsafe"],
    total: 2,
  };
  expect(
    validateAnalyzerResult(request, {
      ...observations,
      coverageEvidence: evidence,
    }),
  ).toMatchObject({
    coverageEvidence: { kind: "selected", paths: ["a.ts"], total: 2 },
  });
  expect(validateAnalyzerResult(request, observations)).not.toHaveProperty(
    "coverageEvidence",
  );
});
