import { identitiesOf } from "../../../helpers/changed-identities.js";
import { syntaxIdentity } from "../../../helpers/source-identity.js";
import { describe, expect, it } from "vitest";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { collectComplexityObservations } from "../../../helpers/complexity-observations.js";

import { complexityAdapters } from "../../../../src/features/complexity/domain/adapter.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import {
  createInspectionFixture,
  createInspectionFixtures,
} from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { collectChangedEntities } from "../../../../src/core/findings/attribution/entities.js";
import { attributeMetricDelta } from "../../../../src/features/check-engine/domain/results/metrics.js";
import { target, complexityContext } from "./adapter-fixture.js";

function perFileLimitChanges(): ChangeSet {
  return {
    files: new Map([
      [
        "src/strict.ts",
        {
          path: "src/strict.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 9 }],
        },
      ],
      [
        "test/renamed.test.ts",
        {
          path: "test/renamed.test.ts",
          previousPath: "src/legacy.ts",
          status: "renamed",
          addedRanges: [{ start: 1, end: 9 }],
        },
      ],
    ]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return (
        (file === "src/strict.ts" || file === "test/renamed.test.ts") &&
        line >= 1 &&
        line <= 9
      );
    },
  };
}

function branchySource(name: string): string {
  return [
    `export function ${name}(value: number) {`,
    "  let total = 0;",
    "  if (value > 0) total += 1;",
    "  if (value > 1) total += 1;",
    "  if (value > 2) total += 1;",
    "  if (value > 3) total += 1;",
    "  return total;",
    "}",
    "",
  ].join("\n");
}

describe("collectComplexityObservations", () => {
  it.each(complexityAdapters)(
    "$id does not parse unrelated unchanged files",
    async (adapter) => {
      const context = await complexityContext(adapter.id as CheckId);
      for (const root of [
        context.snapshots.baselineDir,
        context.snapshots.targetDir,
      ]) {
        await writeFile(
          join(root, "src/untouched.ts"),
          "export const invalid = &;\n",
        );
      }
      const collected = await adapter.collect(context);
      const base = await adapter.collect({ ...context, baseComparison: true });
      expect(base.coverageEvidence).toEqual({
        kind: "selected",
        paths: ["src/changed.ts"],
        total: 1,
      });
      expect(collected.coverageEvidence).toBeUndefined();
      expect(collected.targetObservations).toHaveLength(1);
      expect(collected.baselineObservations).toHaveLength(1);
      expect(collected.targetObservations[0]?.entity?.file).toBe(
        "src/changed.ts",
      );
    },
  );

  it.each(complexityAdapters)(
    "$id needs readable earlier code only for code over the limit",
    async (adapter) => {
      const context = await complexityContext(adapter.id as CheckId);
      const write = (root: string, source: string) =>
        writeFile(join(root, "src/changed.ts"), source);
      await write(context.snapshots.baselineDir, "export const bad = ;\n");
      await expect(adapter.collect(context)).rejects.toMatchObject({
        code: "COMPLEXITY_FILE_ANALYSIS_FAILED",
        message:
          "Complexity analysis could not complete for a baseline source file: Unable to parse source file: src/changed.ts",
      });

      await write(
        context.snapshots.targetDir,
        "export function fixed() {\n  return 0;\n}\n",
      );
      await expect(adapter.collect(context)).resolves.toMatchObject({
        baselineObservations: [],
      });
      await expect(
        adapter.collect({ ...context, baseComparison: true }),
      ).rejects.toMatchObject({ code: "COMPLEXITY_FILE_ANALYSIS_FAILED" });

      await write(context.snapshots.targetDir, "export const worse = ;\n");
      await expect(adapter.collect(context)).rejects.toMatchObject({
        message: expect.stringContaining("for a staged source file") as string,
      });
    },
  );

  it("ignores unused disable notices that are not complexity metrics", async () => {
    await expect(
      collectComplexityObservations(
        "src/result.jsx",
        "export function result(value) { /* eslint-disable-next-line react-hooks/exhaustive-deps */ return value ? 1 : 0; }",
      ),
    ).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ check: "cyclomaticComplexity" }),
      ]),
    );
  });

  it.each(["mjs", "cjs", "mts", "cts"])(
    "supports the managed .%s source extension",
    async (extension) => {
      await expect(
        collectComplexityObservations(
          `src/value.${extension}`,
          "export function value() { return ready ? 1 : 0; }",
        ),
      ).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: "readabilityComplexity",
            identity: expect.stringContaining(`src/value.${extension}`),
          }),
        ]),
      );
    },
  );

  it.each(complexityAdapters)(
    "$id attributes only a worsened changed entity from the staged snapshot",
    async (adapter) => {
      const run = await complexityContext(adapter.id as CheckId);
      await expect(adapter.inspect(run)).resolves.toMatchObject({
        applies: true,
        requiresBaseline: true,
        targets: [target],
      });
      const set = await adapter.collect(run);
      const result = await observationCheckResult(adapter.id, set, run, true);
      const staged = result.findings.filter(
        ({ attribution }) => attribution.staged,
      );

      expect(staged).toHaveLength(1);
      expect(staged[0]).toMatchObject({
        check: adapter.id,
        location: { file: "src/changed.ts", startLine: 1, endLine: 4 },
        attribution: {
          kind: "metric-delta",
          staged: true,
          evidence: expect.arrayContaining([
            expect.stringContaining(
              syntaxIdentity("function:src/changed.ts:changed"),
            ),
          ]),
        },
      });
      expect(
        result.findings
          .filter(({ attribution }) => attribution.staged)
          .every(
            ({ attribution }) =>
              !attribution.evidence.some(
                (item) => item.includes("debt") || item.includes("untouched"),
              ),
          ),
      ).toBe(true);
      const changedTarget = set.targetObservations.find(
        ({ entity }) => entity?.file === "src/changed.ts",
      );
      expect(changedTarget?.metric?.value).toBeGreaterThan(1);
    },
  );

  it.each(complexityAdapters)(
    "$id does not blame a rename for an old complex function",
    async (adapter) => {
      const run = await complexityContext(adapter.id as CheckId);
      const write = (root: string, name: string) =>
        writeFile(join(root, "src/changed.ts"), branchySource(name));
      await write(run.snapshots.baselineDir, "before");
      await write(run.snapshots.targetDir, "after");
      const set = await adapter.collect(run);
      const { findings } = await observationCheckResult(
        adapter.id,
        set,
        run,
        true,
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.attribution.staged).toBe(false);
    },
  );

  it.each(complexityAdapters)(
    "$id stores file-scoped metric limits on both snapshot sides",
    async (adapter) => {
      const { baseline, staged, live } = await createInspectionFixtures();
      const changed = perFileLimitChanges();
      for (const fixture of [baseline, staged, live]) {
        await fixture.writeJson("package.json", {
          name: "fixture",
          private: true,
        });
      }
      await baseline.write(
        "src/strict.ts",
        "export function strictLimit() { return 0; }\n",
      );
      await staged.write("src/strict.ts", branchySource("strictLimit"));
      await live.write("src/strict.ts", branchySource("strictLimit"));
      await baseline.write("src/legacy.ts", branchySource("renamedLimit"));
      await staged.write("test/renamed.test.ts", branchySource("renamedLimit"));
      await live.write("test/renamed.test.ts", branchySource("renamedLimit"));
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "recommended",
        checks: {
          [adapter.id]: {
            severity: "error",
            max: 1,
            blockWorsening: true,
          },
        },
        overrides: [
          {
            files: ["test/**"],
            checks: { [adapter.id]: { max: 99 } },
          },
        ],
      });
      const run: CheckRunContext = {
        repositoryRoot: live.root,
        changeSet: changed,
        config,
        snapshots: {
          baselineDir: baseline.root,
          targetDir: staged.root,
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [],
        },
        baselineInspection: await inspectRepository(baseline.root),
        targetInspection: await inspectRepository(staged.root),
        target,
        policy: config.checks[adapter.id as CheckId],
        policyForFile: testFilePolicyResolver(config, changed),
        signal: new AbortController().signal,
      };

      const set = await adapter.collect(run);
      const srcTarget = set.targetObservations.find(
        ({ entity }) => entity?.file === "src/strict.ts",
      );
      const renamedTarget = set.targetObservations.find(
        ({ entity }) => entity?.file === "test/renamed.test.ts",
      );
      const renamedBaseline = set.baselineObservations.find(
        ({ entity }) => entity?.file === "src/legacy.ts",
      );
      const result = await observationCheckResult(adapter.id, set, run, true);
      const stagedFindings = result.findings.filter(
        ({ attribution }) => attribution.staged,
      );

      expect(srcTarget?.metric?.value).toBe(renamedTarget?.metric?.value);
      expect(srcTarget?.metric?.limit).toBe(1);
      expect(renamedTarget?.metric?.limit).toBe(99);
      expect(renamedBaseline?.metric?.limit).toBe(99);
      expect(stagedFindings.map(({ location }) => location?.file)).toEqual([
        "src/strict.ts",
      ]);
    },
  );

  it.each(complexityAdapters)(
    "$id handles the packaged JavaScript complexity shape",
    async (adapter) => {
      const [baseline, staged] = await Promise.all([
        createInspectionFixture(),
        createInspectionFixture(),
      ]);
      const baselineSource = [
        'eval("1 + 1");',
        "export function decide(first, second) {",
        "  return first && second;",
        "}",
        "",
      ].join("\n");
      const targetSource = [
        'eval("1 + 1");',
        "export function decide(first, second) {",
        "  if (first) {",
        "    if (second) return true;",
        "  }",
        "  return false;",
        "}",
        "",
      ].join("\n");
      for (const fixture of [baseline, staged]) {
        await fixture.writeJson("package.json", {
          name: "fixture",
          private: true,
        });
        await fixture.write(
          "eslint.config.mjs",
          'import js from "@eslint/js";\nexport default [js.configs.recommended];\n',
        );
      }
      await baseline.write("src/index.js", baselineSource);
      await staged.write("src/index.js", targetSource);
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "fast",
        checks: {
          [adapter.id]: { severity: "error", max: 1, blockWorsening: true },
        },
      });
      const changed: ChangeSet = {
        files: new Map([
          [
            "src/index.js",
            {
              path: "src/index.js",
              status: "modified",
              addedRanges: [{ start: 3, end: 6 }],
            },
          ],
        ]),
        isEmpty: false,
        containsAddedLine: (file, line) =>
          file === "src/index.js" && line >= 3 && line <= 6,
      };
      const run: CheckRunContext = {
        repositoryRoot: staged.root,
        changeSet: changed,
        config,
        snapshots: {
          baselineDir: baseline.root,
          targetDir: staged.root,
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [],
        },
        baselineInspection: await inspectRepository(baseline.root),
        targetInspection: await inspectRepository(staged.root),
        target,
        policy: config.checks[adapter.id as CheckId],
        policyForFile: testFilePolicyResolver(config),
        signal: new AbortController().signal,
      };

      const set = await adapter.collect(run);
      await expect(
        observationCheckResult(adapter.id, set, run, true),
      ).resolves.toMatchObject({
        findings: [expect.objectContaining({ check: adapter.id })],
      });

      if (adapter.id === "cyclomaticComplexity") {
        await expect(
          Promise.all(
            complexityAdapters.map(async (candidate) => {
              const candidateRun = {
                ...run,
                policy: config.checks[candidate.id as CheckId],
              };
              const candidateSet = await candidate.collect(candidateRun);
              return observationCheckResult(
                candidate.id,
                candidateSet,
                candidateRun,
                true,
              );
            }),
          ),
        ).resolves.toHaveLength(2);
      }
    },
  );
});

it("reports each metric's most expensive decision without including nested functions", async () => {
  const source = [
    "export function outer(a: boolean, b: boolean) {",
    "  if (a) {",
    "    if (b) return 1;",
    "  }",
    "  function inner() { if (a) { if (b) { if (a) return 2; } } }",
    "  return inner();",
    "}",
  ].join("\n");
  const observations = await collectComplexityObservations(
    "src/value.ts",
    source,
    1,
  );
  for (const name of ["cyclomatic-complexity", "readability-complexity"]) {
    const outer = observations.find(
      (item) => item.rule === name && item.location?.startLine === 1,
    );
    expect(outer?.message).toContain(
      name === "cyclomatic-complexity" ? "line 2 (+2)" : "line 3 (+2)",
    );
    const changed = collectChangedEntities(source, "src/value.ts", [
      { start: 1, end: 7 },
    ]);
    const finding = attributeMetricDelta(
      undefined,
      outer!,
      identitiesOf(changed),
      {
        limit: 1,
        blockWorsening: true,
      },
    );
    expect(finding.message).toContain(
      name === "cyclomatic-complexity"
        ? "complexity 3 (limit 1). Largest branch at line 2 (+2)."
        : "complexity 3 (limit 1). Largest decision at line 3 (+2).",
    );
    expect(finding.attribution.staged).toBe(true);
  }
});

it("identifies a later cyclomatic branch whose nested decisions outweigh an earlier branch", async () => {
  const source = [
    "export function f(a: boolean, b: boolean, c: boolean) {",
    "  if (a) work();",
    "  if (b) {",
    "    if (c) work();",
    "    function nested() { if (a) { if (b) work(); } }",
    "    nested();",
    "  }",
    "}",
  ].join("\n");
  const observations = await collectComplexityObservations("value.ts", source);
  const outer = observations.find(
    (item) =>
      item.rule === "cyclomatic-complexity" && item.location?.startLine === 1,
  );
  expect(outer?.message).toContain("line 3 (+2)");
});
