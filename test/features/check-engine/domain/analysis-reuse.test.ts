import { afterEach, describe, expect, it, vi } from "vitest";
import { Linter } from "eslint";
import {
  analysisStore,
  createAnalysisReuseSession,
  withAnalysisReuseSession,
} from "../../../../src/core/findings/analysis-reuse.js";
import { collectComplexityObservations } from "../../../helpers/complexity-observations.js";
import {
  cyclomaticComplexityAdapter,
  readabilityComplexityAdapter,
} from "../../../../src/features/complexity/domain/adapter.js";
import { createManagedEslint } from "../../../../src/features/managed-eslint/domain/load-engine.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { join } from "node:path";
import { readFile, realpath } from "node:fs/promises";
import { lintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { reactCorrectnessAdapter } from "../../../../src/features/react/domain/correctness-adapter.js";
import { reactAccessibilityAdapter } from "../../../../src/features/react/domain/accessibility-adapter.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import type {
  CheckRunContext,
  ObservationCheckAdapter,
} from "../../../../src/core/checks/contract/adapter.js";
import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import {
  countSyntaxParses,
  countContainedSourceReads,
  restoreAnalysisProbes,
} from "../../../helpers/analysis-probes.js";

afterEach(restoreAnalysisProbes);

const branch =
  "export function branch(value: boolean) { if (value) return 1; return 0; }";

describe("owned analysis reuse", () => {
  it("keeps literal complexity metrics and independent limits with one syntax parse", async () => {
    const parses = countSyntaxParses();
    const verify = vi.spyOn(Linter.prototype, "verify");
    const session = createAnalysisReuseSession();
    try {
      await withAnalysisReuseSession(session, async () => {
        const first = await collectComplexityObservations(
          "src/branch.ts",
          branch,
          3,
        );
        const second = await collectComplexityObservations(
          "src/branch.ts",
          branch,
          9,
        );
        expect(first.map(({ metric }) => metric)).toEqual([
          { name: "cyclomatic-complexity", value: 2, limit: 3 },
          { name: "readability-complexity", value: 1, limit: 3 },
        ]);
        expect(second.map(({ metric }) => metric)).toEqual([
          { name: "cyclomatic-complexity", value: 2, limit: 9 },
          { name: "readability-complexity", value: 1, limit: 9 },
        ]);
        expect(parses()).toBe(1);
        expect(verify).toHaveBeenCalledTimes(1);
      });
    } finally {
      await session.close();
    }
  });

  it("runs the common complexity traversal once and rechecks changed on-disk bytes", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("src/branch.ts", branch);
    const owner = createAnalysisReuseSession();
    const verify = vi.spyOn(Linter.prototype, "verify");
    try {
      await withAnalysisReuseSession(owner, async () => {
        const engine = () =>
          createManagedEslint({
            cwd: fixture.root,
            mode: "complexity",
            managedIgnores: [],
          });
        const first = await engine().lintFiles(["src/branch.ts"]);
        const second = await engine().lintFiles(["src/branch.ts"]);
        expect(first).toEqual(second);
        expect(first[0]?.messages.map(({ message }) => message)).toEqual([
          "Function 'branch' has a complexity of 2. Maximum allowed is 0.",
          "zedbee-readability:1:1:1",
          "zedbee-cyclomatic-hotspot:1:1",
        ]);
        expect(verify).toHaveBeenCalledTimes(1);
        await fixture.write(
          "src/branch.ts",
          "export function branch() { return 0; }",
        );
        const changed = await engine().lintFiles(["src/branch.ts"]);
        expect(changed[0]?.messages.map(({ message }) => message)).toEqual([
          "Function 'branch' has a complexity of 1. Maximum allowed is 0.",
          "zedbee-readability:0:0:0",
          "zedbee-cyclomatic-hotspot:0:0",
        ]);
        expect(verify).toHaveBeenCalledTimes(2);
      });
    } finally {
      await owner.close();
    }
  });

  it("preserves explicitly requested generated paths without walking unrelated directories", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("dist/branch.ts", branch);
    await fixture.write("unrelated/deep/file.ts", "export {};");
    await fixture.symlink("/", "unrelated/outside");
    const engine = () =>
      createManagedEslint({
        cwd: fixture.root,
        mode: "complexity",
        managedIgnores: [],
      });
    const standalone = await engine().lintFiles(["dist/branch.ts"]);
    expect(standalone[0]?.messages).toHaveLength(3);
    const owner = createAnalysisReuseSession();
    try {
      await withAnalysisReuseSession(owner, async () => {
        expect(await engine().lintFiles(["dist/branch.ts"])).toEqual(
          standalone,
        );
        expect(await engine().lintFiles(["missing.ts"])).toEqual([]);
      });
    } finally {
      await owner.close();
    }
  });

  it("keeps complexity ignore configuration and file aliases out of each other's raw results", async () => {
    const fixture = await createInspectionFixture();
    await fixture.write("src/branch.ts", branch);
    const ignored = () =>
      createManagedEslint({
        cwd: fixture.root,
        mode: "complexity",
        managedIgnores: ["src/**"],
      });
    const active = () =>
      createManagedEslint({
        cwd: fixture.root,
        mode: "complexity",
        managedIgnores: [],
      });
    const expectedIgnored = await ignored().lintFiles(["src/branch.ts"]);
    const expectedActive = await active().lintFiles(["src/branch.ts"]);
    const canonicalRoot = await realpath(fixture.root);
    const canonical = () =>
      createManagedEslint({
        cwd: canonicalRoot,
        mode: "complexity",
        managedIgnores: [],
      });
    const expectedCanonical = await canonical().lintFiles(["src/branch.ts"]);
    const owner = createAnalysisReuseSession();
    try {
      await withAnalysisReuseSession(owner, async () => {
        expect(await active().lintFiles(["src/branch.ts"])).toEqual(
          expectedActive,
        );
        expect(await ignored().lintFiles(["src/branch.ts"])).toEqual(
          expectedIgnored,
        );
        expect(await canonical().lintFiles(["src/branch.ts"])).toEqual(
          expectedCanonical,
        );
      });
    } finally {
      await owner.close();
    }
  });

  it("matches independently selected real lint, React and complexity checks when they share a session", async () => {
    const baseline = await createInspectionFixture();
    const target = await createInspectionFixture();
    for (const fixture of [baseline, target])
      await fixture.writeJson("package.json", {
        name: "reuse-parity",
        private: true,
        dependencies: { react: "19.0.0", "react-dom": "19.0.0" },
      });
    await baseline.write("src/app.tsx", "export const App = () => <main />;\n");
    await target.write(
      "src/app.tsx",
      "import { useState } from 'react';\nexport function App({ready}: {ready: boolean}) {\n if (ready) useState(0);\n const unused = 1;\n return <img />;\n}\n",
    );
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: {
        lint: { typeInformation: "basic" },
        cyclomaticComplexity: { max: 1 },
        readabilityComplexity: { max: 9 },
      },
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
        files: new Map([
          [
            "src/app.tsx",
            {
              path: "src/app.tsx",
              status: "modified",
              addedRanges: [{ start: 1, end: 6 }],
            },
          ],
        ]),
        isEmpty: false,
        containsAddedLine: () => true,
      },
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    const adapters = [
      lintAdapter,
      reactCorrectnessAdapter,
      reactAccessibilityAdapter,
      cyclomaticComplexityAdapter,
      readabilityComplexityAdapter,
    ];
    const collect = async (adapter: ObservationCheckAdapter) =>
      adapter.collect({
        ...context,
        policy: config.checks[adapter.id as CheckId],
      });
    const standalone: Awaited<
      ReturnType<ObservationCheckAdapter["collect"]>
    >[] = [];
    for (const adapter of adapters) standalone.push(await collect(adapter));
    expect(standalone[0]!.targetObservations.map(({ rule }) => rule)).toContain(
      "@typescript-eslint/no-unused-vars",
    );
    expect(standalone[1]!.targetObservations.map(({ rule }) => rule)).toContain(
      "react-hooks/rules-of-hooks",
    );
    expect(standalone[2]!.targetObservations.map(({ rule }) => rule)).toContain(
      "jsx-a11y/alt-text",
    );
    expect(standalone[3]!.targetObservations[0]?.metric).toEqual({
      name: "cyclomatic-complexity",
      value: 2,
      limit: 1,
    });
    expect(standalone[4]!.targetObservations[0]?.metric).toEqual({
      name: "readability-complexity",
      value: 1,
      limit: 9,
    });
    const owner = createAnalysisReuseSession();
    const reads = countContainedSourceReads("/src/app.tsx");
    try {
      await withAnalysisReuseSession(owner, async () => {
        for (let index = 0; index < adapters.length; index += 1)
          expect(await collect(adapters[index]!)).toEqual(standalone[index]);
        expect(reads()).toBe(11);
        for (const adapter of [...adapters].reverse()) await collect(adapter);
        expect(reads()).toBe(22);
        const cancelled = new AbortController();
        cancelled.abort(new Error("cancelled collection"));
        await expect(
          lintAdapter.collect({ ...context, signal: cancelled.signal }),
        ).rejects.toThrow();
        const originalSource = await readFile(
          join(target.root, "src/app.tsx"),
          "utf8",
        );
        await target.write("src/app.tsx", "export function App(");
        await expect(collect(cyclomaticComplexityAdapter)).rejects.toThrow();
        await target.write("src/app.tsx", originalSource);
        expect(await collect(lintAdapter)).toEqual(standalone[0]);
      });
    } finally {
      await owner.close();
    }
  });

  it("preserves separate nested and concurrent owners and survives failed callbacks until close", async () => {
    const one = createAnalysisReuseSession();
    const two = createAnalysisReuseSession();
    const family = Symbol("shared value");
    let computed = 0;
    const useShared = () => {
      const store = analysisStore<string>(family);
      if (store?.get("key") !== undefined) return;
      computed += 1;
      store?.set("key", "value", 10);
    };
    try {
      await withAnalysisReuseSession(one, async () => {
        useShared();
        await withAnalysisReuseSession(two, async () => {
          useShared();
        });
        useShared();
      });
      await expect(
        withAnalysisReuseSession(one, async () => {
          throw new Error("cancelled");
        }),
      ).rejects.toThrow("cancelled");
      await Promise.all(
        [one, two].map((owner) =>
          withAnalysisReuseSession(owner, async () => {
            await Promise.resolve();
            useShared();
          }),
        ),
      );
      expect(computed).toBe(2);
      await one.close();
      await expect(
        withAnalysisReuseSession(one, async () => useShared()),
      ).rejects.toThrow(/closed/i);
      await withAnalysisReuseSession(two, async () => {
        useShared();
      });
      expect(computed).toBe(2);
    } finally {
      await one.close();
      await two.close();
    }
    useShared();
    expect(computed).toBe(3);
  });

  it("releases retained values at close, rejects in-flight scopes, and bypasses over-budget retention", async () => {
    const owner = createAnalysisReuseSession();
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const family = Symbol("owned fixture input");
    let store!: NonNullable<ReturnType<typeof analysisStore<object>>>;
    const run = withAnalysisReuseSession(owner, async () => {
      store = analysisStore<object>(family)!;
      store.set("small", { source: "secret source" }, 100);
      store.set(
        "large",
        { source: "large accounting reservation" },
        1024 * 1024 * 1024,
      );
      expect(store.get("large")).toBeUndefined();
      expect(store.get("small")).toEqual({ source: "secret source" });
      await gate;
      store.set("late", { source: "late source" }, 100);
    });
    await owner.close();
    resume();
    await expect(run).rejects.toThrow(/closed/i);
    expect(store.get("small")).toBeUndefined();
    expect(store.get("late")).toBeUndefined();
  });
});
