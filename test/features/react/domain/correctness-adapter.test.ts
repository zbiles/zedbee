import { failingEslintResults } from "../../../helpers/eslint-results.js";
import { access } from "node:fs/promises";
import { join, posix } from "node:path";
import type { Linter } from "eslint";
import { describe, expect, it } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { createReactAdapter } from "../../../../src/features/react/domain/adapter.js";
import { managedReactCorrectnessConfig } from "../../../../src/features/managed-eslint/domain/react-config.js";
import { reactCorrectnessAdapter } from "../../../../src/features/react/domain/correctness-adapter.js";
import { createReactVersionResolver } from "../../../../src/features/react/domain/version.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type {
  ChangeSet,
  ChangedFile,
} from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import type { RepositoryInspection } from "../../../../src/core/project/types.js";
import {
  createInspectionFixtures,
  type InspectionFixture,
} from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { reactContext } from "./correctness-adapter-fixture.js";

async function writeReactResolutionFixture(
  fixture: InspectionFixture,
  version: "18.3.1" | "19.2.0",
): Promise<void> {
  await fixture.writeJson("package.json", {
    name: "fixture",
    private: true,
    dependencies: { react: ">=18 <20", "react-dom": ">=18 <20" },
  });
  await fixture.writeJson("package-lock.json", {
    lockfileVersion: 3,
    packages: {
      "": {},
      "node_modules/react": { version },
    },
  });
}

describe("reactCorrectnessAdapter", () => {
  it("plans a reported official React plugin fix from the target snapshot", async () => {
    const source = 'export const App = () => <div class="button" />;\n';
    const { run } = await reactContext("react", {
      cleanSource: 'export const App = () => <div className="button" />;\n',
      stagedSource: source,
    });
    const collected = await reactCorrectnessAdapter.collect(run);
    const result = await observationCheckResult(
      "reactCorrectness",
      collected,
      run,
      true,
    );
    const finding = result.findings.find(
      ({ rule }) => rule === "react/no-unknown-property",
    );

    expect(finding).toBeDefined();
    await expect(
      reactCorrectnessAdapter.planFixes?.(run, [finding!]),
    ).resolves.toEqual([
      expect.objectContaining({
        checkId: "reactCorrectness",
        file: "src/app.tsx",
        baseSource: source,
        edits: [expect.objectContaining({ findingId: finding!.id })],
      }),
    ]);
  });

  it("parses each lockfile once per immutable snapshot across many workspaces", async () => {
    const workspaceCount = 8;
    const { baseline, staged: target, live } = await createInspectionFixtures();
    const fixtures = [baseline, target, live] as const;
    for (const fixture of fixtures) {
      await fixture.writeJson("package.json", {
        private: true,
        workspaces: ["packages/*"],
      });
      for (let index = 0; index < workspaceCount; index += 1) {
        const root = `packages/app-${index}`;
        await fixture.writeJson(`${root}/package.json`, {
          name: `app-${index}`,
          dependencies: { react: ">=18 <20", "react-dom": ">=18 <20" },
        });
        await fixture.write(
          `${root}/src/app.tsx`,
          "export const App = () => <main />;\n",
        );
        await fixture.writeJson(`${root}/package-lock.json`, {
          lockfileVersion: 3,
          packages: {},
        });
      }
    }
    const [baselineInspection, targetInspection] = await Promise.all([
      inspectRepository(baseline.root),
      inspectRepository(target.root),
    ]);
    const parseCounts = new Map<string, number>();
    const resolverInspections: RepositoryInspection[] = [];
    const resolverFactory = (inspection: RepositoryInspection) => {
      resolverInspections.push(inspection);
      return createReactVersionResolver(
        inspection,
        async (current, lockfile) => {
          const key = `${current.snapshotRoot}\0${lockfile}`;
          parseCounts.set(key, (parseCounts.get(key) ?? 0) + 1);
          return Object.freeze([
            Object.freeze({
              name: "react",
              version: current === baselineInspection ? "18.3.1" : "19.2.0",
              ecosystem: "npm" as const,
              lockfilePath: lockfile,
              importer: ".",
              dependencyPath: Object.freeze(["react"]),
            }),
          ]);
        },
      );
    };
    const configuredVersions: {
      readonly cwd: string;
      readonly version?: string;
    }[] = [];
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        createEngine: (options) => {
          configuredVersions.push({
            cwd: options.cwd,
            ...(options.reactVersion === undefined
              ? {}
              : { version: options.reactVersion }),
          });
          return {
            async lintFiles(patterns) {
              return failingEslintResults(options.cwd, patterns);
            },
          };
        },
        createVersionResolver: resolverFactory,
      },
    );
    const config = resolveConfig({ schemaVersion: 2, profile: "recommended" });
    const changedFiles = new Map<string, ChangedFile>();
    for (let index = 0; index < workspaceCount; index += 1) {
      const path = `packages/app-${index}/src/app.tsx`;
      changedFiles.set(path, {
        path,
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      });
    }
    const changeSet: ChangeSet = {
      files: changedFiles,
      isEmpty: false,
      containsAddedLine: () => true,
    };

    await Promise.all(
      targetInspection.workspaces
        .filter(({ relativeRoot }) => relativeRoot !== ".")
        .map((workspace) =>
          adapter.collect({
            repositoryRoot: live.root,
            changeSet,
            config,
            snapshots: {
              baselineDir: baseline.root,
              targetDir: target.root,
              baselineRef: "HEAD",
              targetRef: "index",
              unsupportedEntries: [],
            },
            baselineInspection,
            targetInspection,
            target: {
              id: workspace.relativeRoot,
              kind: "workspace",
              relativeRoot: workspace.relativeRoot,
            },
            policy: config.checks.reactCorrectness,
            policyForFile: testFilePolicyResolver(config),
            signal: new AbortController().signal,
          }),
        ),
    );

    expect(resolverInspections).toHaveLength(2);
    expect(new Set(resolverInspections)).toEqual(
      new Set([baselineInspection, targetInspection]),
    );
    expect(parseCounts.size).toBe(
      baselineInspection.lockfiles.length + targetInspection.lockfiles.length,
    );
    expect([...parseCounts.values()].every((count) => count === 1)).toBe(true);
    expect(
      configuredVersions.filter(
        ({ cwd, version }) =>
          cwd === baselineInspection.snapshotRoot && version === "18.3.1",
      ),
    ).toHaveLength(workspaceCount);
    expect(
      configuredVersions.filter(
        ({ cwd, version }) =>
          cwd === targetInspection.snapshotRoot && version === "19.2.0",
      ),
    ).toHaveLength(workspaceCount);
    expect(
      targetInspection.lockfiles.every((lockfile) =>
        posix.dirname(lockfile).startsWith("packages/app-"),
      ),
    ).toBe(true);
  });

  it("calibration resolves baseline and target React versions independently", async () => {
    const { fixtures, run } = await reactContext("react");
    await writeReactResolutionFixture(fixtures.baseline, "18.3.1");
    await writeReactResolutionFixture(fixtures.staged, "19.2.0");
    const context: CheckRunContext = {
      ...run,
      baselineInspection: await inspectRepository(fixtures.baseline.root),
      targetInspection: await inspectRepository(fixtures.staged.root),
    };
    const versions: string[] = [];
    const configFactory = (version: string): Linter.Config => {
      versions.push(version);
      return managedReactCorrectnessConfig(version);
    };
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      { correctnessConfig: configFactory },
    );

    await adapter.collect(context);

    expect(versions).toEqual(["19.2.0", "18.3.1"]);
  });

  it("calibration never executes project React from node_modules", async () => {
    const { fixtures, run } = await reactContext("react");
    await writeReactResolutionFixture(fixtures.staged, "19.2.0");
    await fixtures.staged.write(
      "node_modules/react/index.js",
      [
        `require("node:fs").writeFileSync(${JSON.stringify(join(fixtures.staged.root, "REACT_EXECUTED"))}, "yes");`,
        "module.exports = {};",
        "",
      ].join("\n"),
    );
    const targetInspection = await inspectRepository(fixtures.staged.root);
    const context: CheckRunContext = {
      ...run,
      targetInspection,
    };
    const versions: string[] = [];
    const adapter = createReactAdapter(
      "reactCorrectness",
      "react-correctness",
      {
        correctnessConfig: (version): Linter.Config => {
          versions.push(version);
          return managedReactCorrectnessConfig(version);
        },
      },
    );

    await adapter.collect(context);

    const workspace = targetInspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === ".",
    );
    expect(workspace).toBeDefined();
    await expect(
      createReactVersionResolver(targetInspection).then((resolve) =>
        resolve(workspace!),
      ),
    ).resolves.toEqual({ version: "19.2.0", source: "lockfile" });
    expect(versions[0]).toBe("19.2.0");
    await expect(
      access(join(fixtures.staged.root, "REACT_EXECUTED")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["react", "ink"] as const)(
    "finds Rules of Hooks and missing-key violations in a %s workspace",
    async (environment) => {
      const { run } = await reactContext(environment);

      await expect(reactCorrectnessAdapter.inspect(run)).resolves.toMatchObject(
        {
          applies: true,
          requiresBaseline: true,
          targets: [{ id: ".", kind: "workspace", relativeRoot: "." }],
        },
      );
      const result = await reactCorrectnessAdapter.collect(run);

      expect(result.targetObservations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: "react-hooks/rules-of-hooks" }),
          expect.objectContaining({ rule: "react/jsx-key" }),
        ]),
      );
    },
  );

  it.each(["js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts"])(
    "parses managed .%s source without project configuration",
    async (extension) => {
      const filePath = `src/app.${extension}`;
      const { run } = await reactContext("react", {
        filePath,
        cleanSource: "export function App() { return null; }\n",
        stagedSource:
          "export function App(ready) { if (ready) useState(0); return null; }\n",
      });

      const result = await reactCorrectnessAdapter.collect(run);

      expect(result.targetObservations).toContainEqual(
        expect.objectContaining({
          rule: "react-hooks/rules-of-hooks",
          location: expect.objectContaining({ file: filePath }),
        }),
      );
    },
  );

  it("returns a parsing observation instead of an empty success for malformed JSX", async () => {
    const { fixtures, run } = await reactContext("react");
    await fixtures.staged.write(
      "src/app.tsx",
      "export const App = () => <main>;\n",
    );

    const result = await reactCorrectnessAdapter.collect(run);

    expect(result.targetObservations).toContainEqual(
      expect.objectContaining({
        check: "reactCorrectness",
        rule: "eslint/parsing-error",
        location: expect.objectContaining({ file: "src/app.tsx" }),
      }),
    );
  });

  it("never executes project ESLint config and emits only normalized observations", async () => {
    const { fixtures, run } = await reactContext("react");
    await fixtures.staged.write(
      "eslint.config.mjs",
      [
        'import { writeFileSync } from "node:fs";',
        'writeFileSync("CONFIG_EXECUTED", "yes");',
        "export default [];",
        "",
      ].join("\n"),
    );

    const collected = await reactCorrectnessAdapter.collect(run);
    const serialized = JSON.stringify(collected);

    await expect(
      access(join(fixtures.staged.root, "CONFIG_EXECUTED")),
    ).rejects.toThrow();
    expect(serialized).not.toContain(fixtures.staged.root);
    expect(serialized).not.toContain(fixtures.live.root);
    expect(serialized).not.toContain("useState } from");
    expect(serialized).not.toContain('"fix"');
    expect(serialized).not.toContain('"suggestions"');
  });
});
