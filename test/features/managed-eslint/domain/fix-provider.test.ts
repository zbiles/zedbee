import { describe, expect, it } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../src/core/catalog/check-target.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { createLintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { createManagedEslint } from "../../../../src/features/managed-eslint/domain/load-engine.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { createInspectionFixtures } from "../../../core/project/fixture.js";
import { planManagedEslintFixes } from "../../../../src/features/managed-eslint/domain/fix-provider.js";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../../src/core/findings/analysis-reuse.js";
import { captureAnalysisSources } from "../../../../src/features/check-workers/data/capture-sources.js";
import { withAnalysisSourceCapture } from "../../../../src/core/files/source-capture.js";
import { composeExactFixes } from "../../../../src/features/fix/domain/exact-edits.js";
import { changeSetOf } from "../../../helpers/change-set.js";

const target: CheckTarget = { id: ".", kind: "workspace", relativeRoot: "." };

describe("planManagedEslintFixes", () => {
  it.each([false, true, "sources", "marker"])(
    "plans only reported official lint fixes and never ESLint suggestions (session=%s)",
    async (reuse) => {
      const run = async () => {
        const { baseline, staged, live } = await createInspectionFixtures();
        const cleanSource = "export const used = 1;\n";
        // Some editors start files with an invisible byte order mark.
        const marker = reuse === "marker" ? "\uFEFF" : "";
        const fixableSource = `${marker}export const used = 1;;\nconst unused = 2;\n`;
        const unreportedSource = "export const preexisting = 1;;\n";
        for (const fixture of [baseline, staged, live]) {
          await fixture.writeJson("package.json", {
            name: "fixture",
            private: true,
          });
          await fixture.write("src/value.js", cleanSource);
          await fixture.write("test/preexisting.js", unreportedSource);
        }
        await staged.write("src/value.js", fixableSource);

        const changes = changeSetOf([
          {
            path: "src/value.js",
            status: "modified",
            addedRanges: [{ start: 1, end: 2 }],
          },
        ]);
        const config = resolveConfig({
          schemaVersion: 2,
          profile: "recommended",
          checks: {
            lint: {
              rules: { "no-extra-semi": "error", "no-unused-vars": "error" },
            },
          },
          overrides: [
            {
              files: ["test/**"],
              checks: { lint: { rules: { "no-unused-vars": "off" } } },
            },
          ],
        });
        const context: CheckRunContext = {
          repositoryRoot: live.root,
          changeSet: changes,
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
          policy: config.checks.lint,
          policyForFile: testFilePolicyResolver(config, changes),
          signal: new AbortController().signal,
        };
        const check = async () => {
          const collected = await createLintAdapter().collect(context);
          const reported = await observationCheckResult(
            "lint",
            collected,
            context,
            true,
          );
          const officialFix = reported.findings.find(
            (finding) => finding.rule === "no-extra-semi",
          );
          const suggestionOnly = reported.findings.find(
            (finding) => finding.rule === "no-unused-vars",
          );
          expect(officialFix).toBeDefined();
          expect(suggestionOnly).toBeDefined();

          const candidates = await planManagedEslintFixes(
            {
              context,
              checkId: "lint",
              files: ["src/value.js", "test/preexisting.js"],
              createEngine: () =>
                createManagedEslint({
                  cwd: context.targetInspection.snapshotRoot,
                  mode: "lint",
                  managedIgnores: [],
                  ruleOverrides: {
                    "no-extra-semi": "error",
                    "no-unused-vars": "error",
                  },
                }),
            },
            [officialFix!, suggestionOnly!],
          );

          expect(candidates).toEqual([
            expect.objectContaining({
              kind: "exact-file",
              checkId: "lint",
              file: "src/value.js",
              baseSource: fixableSource,
              edits: [
                expect.objectContaining({
                  findingId: officialFix!.id,
                }),
              ],
            }),
          ]);
          expect(
            composeExactFixes(
              fixableSource,
              fixableSource,
              candidates[0]!.edits,
            ),
          ).toBe(`${marker}export const used = 1;\nconst unused = 2;\n`);
          expect(JSON.stringify(candidates)).not.toContain("suggestions");
          expect(JSON.stringify(candidates)).not.toContain("preexisting");
          expect(Object.isFrozen(candidates)).toBe(true);
          expect(Object.isFrozen(candidates[0])).toBe(true);
        };
        if (reuse !== "sources") return check();
        const capture = (await captureAnalysisSources(
          [baseline, staged].map((fixture) => ({
            snapshotRoot: fixture.root,
            paths: ["src/value.js", "test/preexisting.js"],
          })),
        ))!;
        // Findings and official edits must refer to the acquired version.
        await staged.write("src/value.js", cleanSource);
        try {
          await withAnalysisSourceCapture(capture, check);
        } finally {
          await capture.close();
        }
      };
      if (reuse !== true) return run();
      const owner = createAnalysisReuseSession();
      try {
        await withAnalysisReuseSession(owner, run);
      } finally {
        await owner.close();
      }
    },
  );
});
