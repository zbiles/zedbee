import { describe, expect, it } from "vitest";
import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { dependencyArchitectureAdapter } from "../../../src/checks/dependency-architecture/adapter.js";
import { DEPENDENCY_RULE_NAMES } from "../../../src/checks/dependency-architecture/rules.js";
import { observationCheckResult } from "../../../src/checks/results/observation-result.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";
import {
  target,
  changes,
  edgeContext,
  stagedFindings,
} from "./adapter-fixture.js";

describe("dependencyArchitectureAdapter", () => {
  it("attributes a graph regression caused only by a manifest change", async () => {
    const [baseline, staged, live] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    await baseline.writeJson("package.json", {
      dependencies: { "left-pad": "1.3.0" },
    });
    await staged.writeJson("package.json", {
      devDependencies: { "left-pad": "1.3.0" },
    });
    await live.writeJson("package.json", {
      dependencies: { "left-pad": "9.9.9-live" },
    });
    for (const fixture of [baseline, staged, live]) {
      await fixture.write(
        "src/changed.ts",
        "import leftPad from 'left-pad'; export const value = leftPad;\n",
      );
    }
    const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
    const context: CheckRunContext = {
      repositoryRoot: live.root,
      changeSet: changes("package.json"),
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
      policy: config.checks.dependencyArchitecture,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    await expect(
      dependencyArchitectureAdapter.inspect(context),
    ).resolves.toMatchObject({
      applies: true,
      targets: [target],
    });
    expect(await stagedFindings(context)).toEqual([
      expect.objectContaining({
        rule: DEPENDENCY_RULE_NAMES.productionToDev,
        attribution: expect.objectContaining({
          staged: true,
          evidence: expect.arrayContaining(["project-delta"]),
        }),
      }),
    ]);
  });

  it.each([false, true])(
    "attributes unchanged JavaScript graph findings to canonical config-target-only alias changes (root link: %s)",
    async (rootLink) => {
      const baseline = await createInspectionFixture();
      const staged = await createInspectionFixture();
      for (const fixture of [baseline, staged]) {
        await fixture.writeJson("package.json", {
          name: "fixture",
          type: "module",
        });
        await fixture.write(
          "src/a.js",
          "import { b } from '@entry'; export const a = b;\n",
        );
        await fixture.write(
          "src/b.js",
          "import { a } from './a.js'; export const b = a;\n",
        );
        await fixture.write("src/leaf.js", "export const b = 1;\n");
        await fixture.writeJson("config/base.json", {
          compilerOptions: {
            allowJs: true,
            module: "NodeNext",
            moduleResolution: "NodeNext",
            baseUrl: rootLink ? "." : "..",
            paths: {
              "@entry": [fixture === baseline ? "src/leaf.js" : "src/b.js"],
            },
          },
          include: ["src"],
        });
        await fixture.symlink("base.json", "config/alias.json");
        if (rootLink)
          await fixture.symlink("config/alias.json", "tsconfig.json");
        else
          await fixture.writeJson("tsconfig.json", {
            extends: "./config/alias.json",
            include: ["src"],
          });
      }
      const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
      const context: CheckRunContext = {
        repositoryRoot: staged.root,
        changeSet: changes("config/base.json"),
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
        policy: config.checks.dependencyArchitecture,
        policyForFile: testFilePolicyResolver(config),
        signal: new AbortController().signal,
      };
      expect(
        await dependencyArchitectureAdapter.inspect(context),
      ).toMatchObject({ applies: true });
      expect(await stagedFindings(context)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            attribution: expect.objectContaining({
              staged: true,
              evidence: expect.arrayContaining(["project-delta"]),
            }),
          }),
        ]),
      );
    },
  );

  it("runs surviving graph targets and attributes unchanged consumers when another workspace is removed", async () => {
    const [baseline, staged] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    for (const fixture of [baseline, staged]) {
      await fixture.writeJson("apps/web/package.json", {
        name: "web",
        dependencies: { shared: "*" },
      });
      await fixture.write(
        "apps/web/index.js",
        "import { shared } from 'shared'; export const web = shared;\n",
      );
    }
    await baseline.writeJson("packages/shared/package.json", {
      name: "shared",
      main: "index.js",
    });
    await baseline.write(
      "packages/shared/index.js",
      "export const shared = 1;\n",
    );
    const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
    const changes = new Map(
      ["packages/shared/package.json", "packages/shared/index.js"].map(
        (path) => [path, { path, status: "deleted" as const, addedRanges: [] }],
      ),
    );
    const changeSet: ChangeSet = {
      files: changes,
      isEmpty: false,
      containsAddedLine: () => false,
    };
    const context: CheckRunContext = {
      repositoryRoot: staged.root,
      changeSet,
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
      target: { id: "apps/web", kind: "workspace", relativeRoot: "apps/web" },
      policy: config.checks.dependencyArchitecture,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    expect(await dependencyArchitectureAdapter.inspect(context)).toMatchObject({
      applies: true,
      targets: [context.target],
    });
    expect(await stagedFindings(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: DEPENDENCY_RULE_NAMES.unresolved,
          location: { file: "apps/web/index.js" },
        }),
      ]),
    );
  });

  it("accepts explicit null and conditional package exports", async () => {
    const context = await edgeContext(
      "export const changed = 2;\n",
      async (fixture) => {
        await fixture.writeJson("package.json", {
          name: "fixture",
          exports: {
            ".": ["./src/changed.ts", null],
            "./private": null,
            "./browser": { browser: null, default: "./src/changed.ts" },
          },
        });
      },
    );
    expect(await stagedFindings(context)).toEqual([]);
  });

  it.each([
    { exportTarget: null, blocked: true },
    {
      exportTarget: { import: null, default: "./src/private.ts" },
      blocked: true,
    },
    {
      exportTarget: { browser: null, default: "./src/private.ts" },
      blocked: false,
    },
    {
      exportTarget: [null, { browser: null }, "./src/private.ts"],
      blocked: false,
    },
  ])(
    "honors package export selection: $exportTarget",
    async ({ exportTarget, blocked }) => {
      const context = await edgeContext(
        "import { value } from 'fixture/private'; export const changed = value;\n",
        async (fixture) => {
          await fixture.writeJson("package.json", {
            name: "fixture",
            dependencies: { fixture: "*" },
            exports: { ".": "./src/changed.ts", "./private": exportTarget },
          });
          await fixture.write("src/private.ts", "export const value = 1;\n");
        },
      );
      const findings = await stagedFindings(context);
      expect(
        findings.some(
          (finding) => finding.rule === DEPENDENCY_RULE_NAMES.unresolved,
        ),
      ).toBe(blocked);
    },
  );

  it("resolves declared workspace packages to their staged source entrypoints", async () => {
    const [baseline, staged, live] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    for (const fixture of [baseline, staged, live]) {
      await fixture.writeJson("package.json", {
        private: true,
        workspaces: ["apps/*", "packages/*"],
      });
      await fixture.writeJson("apps/web/package.json", {
        name: "@repo/web",
        exports: "./src/main.ts",
        dependencies: { "@repo/shared": "workspace:*" },
      });
      await fixture.writeJson("packages/shared/package.json", {
        name: "@repo/shared",
        exports: {
          ".": "./src/main.ts",
          "./feature": "./src/feature.ts",
        },
        dependencies: { "@repo/web": "workspace:*" },
      });
      await fixture.write(
        "apps/web/src/main.ts",
        "import { feature } from '@repo/shared/feature'; export const web = feature;\n",
      );
      await fixture.write("apps/web/src/extra.ts", "export const extra = 1;\n");
      await fixture.write(
        "packages/shared/src/main.ts",
        "export { feature } from './feature.js';\n",
      );
    }
    await baseline.write(
      "packages/shared/src/feature.ts",
      "export const feature = 1;\n",
    );
    await staged.write(
      "packages/shared/src/feature.ts",
      "import { web } from '@repo/web'; export const feature = web;\n",
    );
    await live.write(
      "packages/shared/src/feature.ts",
      "export const feature = 'live';\n",
    );
    const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
    const workspaceTarget: CheckTarget = {
      id: "packages/shared",
      kind: "workspace",
      relativeRoot: "packages/shared",
    };
    const context: CheckRunContext = {
      repositoryRoot: live.root,
      changeSet: changes("packages/shared/src/feature.ts"),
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
      target: workspaceTarget,
      policy: config.checks.dependencyArchitecture,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    const set = await dependencyArchitectureAdapter.collect(context);
    expect(set.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: DEPENDENCY_RULE_NAMES.circular }),
      ]),
    );
    const result = await observationCheckResult(
      "dependencyArchitecture",
      set,
      context,
      true,
    );
    expect(
      result.findings.filter(({ attribution }) => attribution.staged),
    ).toEqual([
      expect.objectContaining({
        rule: DEPENDENCY_RULE_NAMES.circular,
        location: { file: "packages/shared/src/feature.ts" },
      }),
    ]);
  });

  it("still requires resolved workspace imports to be declared", async () => {
    const [baseline, staged, live] = await Promise.all([
      createInspectionFixture(),
      createInspectionFixture(),
      createInspectionFixture(),
    ]);
    for (const fixture of [baseline, staged, live]) {
      await fixture.writeJson("package.json", {
        private: true,
        workspaces: ["apps/*", "packages/*"],
      });
      await fixture.writeJson("apps/web/package.json", { name: "@repo/web" });
      await fixture.writeJson("apps/web/tsconfig.json", {
        compilerOptions: {
          baseUrl: ".",
          paths: {
            "@repo/shared": ["../../packages/shared/src/main.ts"],
          },
        },
        include: ["src"],
      });
      await fixture.writeJson("packages/shared/package.json", {
        name: "@repo/shared",
        exports: "./src/main.ts",
      });
      await fixture.write(
        "packages/shared/src/main.ts",
        "export const shared = 1;\n",
      );
    }
    await baseline.write("apps/web/src/main.ts", "export const web = 1;\n");
    await staged.write(
      "apps/web/src/main.ts",
      "import { shared } from '@repo/shared'; export const web = shared;\n",
    );
    await live.write("apps/web/src/main.ts", "export const web = 'live';\n");
    const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
    const workspaceTarget: CheckTarget = {
      id: "apps/web",
      kind: "workspace",
      relativeRoot: "apps/web",
    };
    const context: CheckRunContext = {
      repositoryRoot: live.root,
      changeSet: changes("apps/web/src/main.ts"),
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
      target: workspaceTarget,
      policy: config.checks.dependencyArchitecture,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    const set = await dependencyArchitectureAdapter.collect(context);
    const result = await observationCheckResult(
      "dependencyArchitecture",
      set,
      context,
      true,
    );
    expect(
      result.findings.filter(({ attribution }) => attribution.staged),
    ).toEqual([
      expect.objectContaining({
        rule: DEPENDENCY_RULE_NAMES.missingDependency,
        location: { file: "apps/web/src/main.ts" },
      }),
    ]);
  });
});
