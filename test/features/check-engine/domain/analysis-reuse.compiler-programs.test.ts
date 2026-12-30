import { afterEach, describe, expect, it, vi } from "vitest";
import ts from "typescript";
import {
  analysisStore,
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../../src/core/findings/analysis-reuse.js";
import { createSnapshotProgram } from "../../../../src/core/checks/compiler/host/compiler-host.js";
import * as compilerHost from "../../../../src/core/checks/compiler/host/compiler-host.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { validateDependencyInputs } from "../../../../src/core/checks/cache/captured-dependencies.js";
import { captureAnalysisDependencies } from "../../../../src/core/checks/compiler/reuse-inputs.js";
import { join } from "node:path";
import { stat, utimes } from "node:fs/promises";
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

  it("isolates actual repositories with the same import and package names but different declarations", async () => {
    const one = await createInspectionFixture();
    const two = await createInspectionFixture();
    for (const [fixture, type] of [
      [one, "string"],
      [two, "number"],
    ] as const) {
      await fixture.writeJson("node_modules/x/package.json", {
        name: "x",
        types: "index.d.ts",
      });
      await fixture.write(
        "node_modules/x/index.d.ts",
        `export const value: ${type};`,
      );
    }
    const makeInput = (repositoryRoot: string) => ({
      repositoryRoot,
      files: {
        "a.ts": "import { value } from 'x'; const result: number = value;",
      },
      rootNames: ["a.ts"],
      options: { noLib: true, types: [] },
    });
    const a = makeInput(one.root);
    const b = makeInput(two.root);
    const owner = createAnalysisReuseSession();
    try {
      await withAnalysisReuseSession(owner, async () => {
        const ca = captureAnalysisDependencies(a);
        const cb = captureAnalysisDependencies(b);
        expect(ca).not.toBe(cb);
        const pa = createSnapshotProgram({
          ...a,
          dependencies: ca,
        }).program;
        const pb = createSnapshotProgram({
          ...b,
          dependencies: cb,
        }).program;
        expect(pa).not.toBe(pb);
        expect(pa.getSemanticDiagnostics().map(({ code }) => code)).toEqual([
          2322,
        ]);
        expect(pb.getSemanticDiagnostics()).toEqual([]);
        expect(validateDependencyInputs(ca.manifest(), a)).toBe(true);
        expect(validateDependencyInputs(cb.manifest(), b)).toBe(true);
        expect(ca.manifest()).not.toEqual(cb.manifest());
        expect(
          createSnapshotProgram({
            ...a,
            dependencies: captureAnalysisDependencies(a),
          }).program,
        ).toBe(pa);
        // Full capture reservations may exhaust the session budget. A second
        // repository must remain isolated and correct when reuse is bypassed.
        const nextCapture = captureAnalysisDependencies(b);
        const next = createSnapshotProgram({
          ...b,
          dependencies: nextCapture,
        }).program;
        expect(next).not.toBe(pa);
        expect(next.getSemanticDiagnostics()).toEqual([]);
        expect(validateDependencyInputs(nextCapture.manifest(), b)).toBe(true);
      });
    } finally {
      await owner.close();
    }
  });

  it("does not retain a compiler program whose capture could not reserve session memory", async () => {
    const fixture = await createInspectionFixture();
    const input = {
      repositoryRoot: fixture.root,
      files: { "a.ts": "export const value = 1;" },
      rootNames: ["a.ts"],
      options: { noLib: true, types: [] },
    };
    const owner = createAnalysisReuseSession();
    try {
      await withAnalysisReuseSession(owner, async () => {
        // Reserve budget without allocating source-sized data. The remaining
        // space fits this tiny program but not its full dependency capture.
        analysisStore(Symbol("other retained analysis"))!.set(
          "reserved",
          {},
          300 * 1024 * 1024,
        );
        const dependencies = captureAnalysisDependencies(input);
        expect(captureAnalysisDependencies(input)).not.toBe(dependencies);
        const first = createSnapshotProgram({
          ...input,
          dependencies,
        }).program;
        const second = createSnapshotProgram({
          ...input,
          dependencies,
        }).program;
        expect(second).not.toBe(first);
        expect(second.getSemanticDiagnostics()).toEqual([]);
        expect(validateDependencyInputs(dependencies.manifest(), input)).toBe(
          true,
        );
      });
    } finally {
      await owner.close();
    }
  });

  it("rotates dependency captures on same-size restored-mtime changes and records lazy program reads", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("node_modules/x/package.json", {
      name: "x",
      types: "index.d.ts",
    });
    await fixture.write(
      "node_modules/x/index.d.ts",
      "export const value: string;",
    );
    const path = join(fixture.root, "node_modules/x/index.d.ts");
    const input = {
      repositoryRoot: fixture.root,
      files: {
        "a.ts": "import { value } from 'x'; const result: number = value;",
      },
      rootNames: ["a.ts"],
      options: { noLib: true, types: [] },
    };
    const owner = createAnalysisReuseSession();
    try {
      await withAnalysisReuseSession(owner, async () => {
        const capture = captureAnalysisDependencies(input);
        const first = createSnapshotProgram({
          ...input,
          dependencies: capture,
        });
        expect(
          first.program.getSemanticDiagnostics().map(({ code }) => code),
        ).toEqual([2322]);
        expect(captureAnalysisDependencies(input)).toBe(capture);
        expect(
          createSnapshotProgram({ ...input, dependencies: capture }).program,
        ).toBe(first.program);
        expect(capture.manifest()?.probes).toContainEqual(
          expect.objectContaining({
            kind: "file",
            path: "packages:x/index.d.ts",
          }),
        );
        expect(validateDependencyInputs(capture.manifest(), input)).toBe(true);
        const before = await stat(path);
        await fixture.write(
          "node_modules/x/index.d.ts",
          "export const value: number;",
        );
        await utimes(path, before.atime, before.mtime);
        const changedCapture = captureAnalysisDependencies(input);
        expect(changedCapture).not.toBe(capture);
        expect(
          createSnapshotProgram({
            ...input,
            dependencies: changedCapture,
          }).program.getSemanticDiagnostics(),
        ).toEqual([]);
        expect(validateDependencyInputs(changedCapture.manifest(), input)).toBe(
          true,
        );
        expect(validateDependencyInputs(capture.manifest(), input)).toBe(false);
      });
    } finally {
      await owner.close();
    }
  });

  it("reuses exact compiler programs but not different source, options, roots or repositories", async () => {
    const owner = createAnalysisReuseSession();
    const input = {
      repositoryRoot: process.cwd(),
      files: { "a.ts": "const value: number = 'wrong';" },
      rootNames: ["a.ts"],
      options: { noLib: true, types: [] },
    };
    try {
      await withAnalysisReuseSession(owner, async () => {
        const first = createSnapshotProgram(input);
        expect(
          first.program.getSemanticDiagnostics().map(({ code }) => code),
        ).toEqual([2322]);
        expect(
          createSnapshotProgram({ ...input, files: { ...input.files } })
            .program,
        ).toBe(first.program);
        const changed = createSnapshotProgram({
          ...input,
          files: { "a.ts": "const value: number = 1;" },
        });
        expect(changed.program.getSemanticDiagnostics()).toEqual([]);
        expect(
          createSnapshotProgram({
            ...input,
            options: { ...input.options, strict: true },
          }).program,
        ).not.toBe(first.program);
        expect(
          createSnapshotProgram({
            ...input,
            snapshotRoot: "/tmp/zedbee-other",
          }).program,
        ).not.toBe(first.program);
        expect(
          createSnapshotProgram({ ...input, rootNames: [] }).program,
        ).not.toBe(first.program);
      });
    } finally {
      await owner.close();
    }
  });
});
