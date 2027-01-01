import { afterEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../../src/core/findings/analysis-reuse.js";
import * as compilerHost from "../../../../src/core/checks/compiler/host/compiler-host.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { validateDependencyInputs } from "../../../../src/core/checks/cache/captured-dependencies.js";
import { lintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import { restoreAnalysisProbes } from "../../../helpers/analysis-probes.js";

afterEach(restoreAnalysisProbes);

describe("owned analysis reuse", () => {
  it("isolates real typed-lint/type programs in both orders with complete dependency metadata", async () => {
    const baseline = await createInspectionFixture();
    const target = await createInspectionFixture();
    for (const fixture of [baseline, target]) {
      await fixture.writeJson("package.json", {
        name: "typed-reuse",
        private: true,
      });
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true, types: [] },
        include: ["src/*.ts"],
      });
    }
    await baseline.write("src/value.ts", "export const result = 1;\n");
    await target.write(
      "src/value.ts",
      "declare const supplied: any;\nexport const result: number = supplied;\nexport const wrong: number = 'wrong';\n",
    );
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
    });
    const context: CheckRunContext = {
      repositoryRoot: target.root,
      snapshots: {
        baselineDir: baseline.root,
        targetDir: target.root,
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
      },
      baselineInspection: await inspectRepository(baseline.root),
      targetInspection: await inspectRepository(target.root),
      target: { id: ".", kind: "workspace", relativeRoot: "." },
      changeSet: {
        files: new Map(),
        isEmpty: false,
        containsAddedLine: () => true,
      },
      config,
      policy: config.checks.types,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    const independentTypes = await typescriptAdapter.collect(context);
    const independentLint = await lintAdapter.collect({
      ...context,
      policy: config.checks.lint,
    });
    expect(
      independentTypes.targetObservations.map(({ rule }) => rule),
    ).toContain("typescript/TS2322");
    expect(
      independentLint.targetObservations.map(({ rule }) => rule),
    ).toContain("@typescript-eslint/no-unsafe-assignment");
    const original = compilerHost.createSnapshotProgram;
    const seen: ts.Program[] = [];
    vi.spyOn(compilerHost, "createSnapshotProgram").mockImplementation(
      (input) => {
        const result = original(input);
        seen.push(result.program);
        return result;
      },
    );
    for (const order of [
      [typescriptAdapter, lintAdapter],
      [lintAdapter, typescriptAdapter],
    ]) {
      const owner = createAnalysisReuseSession();
      seen.length = 0;
      try {
        await withAnalysisReuseSession(owner, async () => {
          for (const adapter of order) {
            const result = await adapter.collect({
              ...context,
              policy: config.checks[adapter.id as CheckId],
            });
            const independent =
              adapter.id === "types" ? independentTypes : independentLint;
            expect(result.baselineObservations).toEqual(
              independent.baselineObservations,
            );
            expect(result.targetObservations).toEqual(
              independent.targetObservations,
            );
            expect(
              validateDependencyInputs(result.dependencyInputs, context),
            ).toBe(true);
          }
          expect(seen).toHaveLength(4);
          expect(seen[0]).not.toBe(seen[1]);
          expect(new Set(seen).size).toBe(4);
        });
      } finally {
        await owner.close();
      }
    }
  });
});
