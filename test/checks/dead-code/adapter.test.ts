import { sourceEntityName } from "../../../src/findings/attribution/source-identity.js";

const knipName = (name: string) => sourceEntityName(JSON.stringify([name]));
import { access, mkdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import type { CheckTarget } from "../../../src/catalog/check-target.js";
import { deadCodeAdapter } from "../../../src/checks/dead-code/adapter.js";
import { dispatchChecks } from "../../../src/checks/dispatch/dispatcher.js";
import { observationCheckResult } from "../../../src/checks/results/observation-result.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet } from "../../../src/git/change-set.js";
import * as sourceReads from "../../../src/project/read-contained-file.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";
import { ObservationCacheStore } from "../../../src/checks/cache/store.js";
import { createManagedKnipConfig } from "../../../src/checks/dead-code/managed-config.js";
import { writeManagedJsonConfig } from "../../../src/checks/duplication/managed-json-config.js";
import { parseKnipReport } from "../../../src/checks/dead-code/parse-report.js";
import { validateDependencyInputs } from "../../../src/checks/cache/captured-dependencies.js";

const target: CheckTarget = { id: ".", kind: "workspace", relativeRoot: "." };

function changes(path: string): ChangeSet {
  return {
    files: new Map([
      [
        path,
        {
          path,
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ],
    ]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return file === path && line === 1;
    },
  };
}

async function context(
  baselineLib: string,
  stagedLib: string,
  stagedManifest: Record<string, unknown> = {},
  extra: (
    fixture: Awaited<ReturnType<typeof createInspectionFixture>>,
  ) => Promise<void> = async () => undefined,
): Promise<CheckRunContext> {
  const [baseline, staged, live] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
  for (const fixture of [baseline, live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      main: "src/index.ts",
      ...stagedManifest,
    });
  }
  for (const fixture of [baseline, staged, live]) await extra(fixture);
  await staged.writeJson("package.json", {
    name: "fixture",
    private: true,
    main: "src/index.ts",
    ...stagedManifest,
  });
  for (const fixture of [baseline, staged, live]) {
    await fixture.write(
      "src/index.ts",
      "import { used } from './lib.js'; console.log(used);\n",
    );
  }
  await baseline.write("src/lib.ts", baselineLib);
  await staged.write("src/lib.ts", stagedLib);
  await live.write("src/lib.ts", "export const used = 'live';\n");
  const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    repositoryRoot: live.root,
    changeSet: changes("src/lib.ts"),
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
    policy: config.checks.deadCode,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}

async function stagedFindings(runContext: CheckRunContext) {
  const set = await deadCodeAdapter.collect(runContext);
  const result = await observationCheckResult(
    "deadCode",
    set,
    runContext,
    true,
  );
  return result.findings.filter(({ attribution }) => attribution.staged);
}

describe("Knip source validation", () => {
  it("stops before reading another source when validation cannot read a file", async () => {
    const run = await context(
      "export const used = 1;",
      "export const used = 2;",
    );
    const read = sourceReads.readContainedFile;
    const attempted: string[] = [];
    const spy = vi
      .spyOn(sourceReads, "readContainedFile")
      .mockImplementation(async (...args) => {
        if (!args[1].endsWith(".ts")) return read(...args);
        attempted.push(args[1]);
        throw new Error("Synthetic source read failure");
      });
    onTestFinished(() => spy.mockRestore());
    await expect(deadCodeAdapter.collect(run)).rejects.toThrow(
      "Dead-code analysis failed.",
    );
    expect(attempted).toHaveLength(1);
  });
});

describe("captured Knip execution", () => {
  it.each(["node_modules", "web/node_modules"])(
    "recognizes a workspace script using commands installed in %s",
    async (installation) => {
      const run = await context(
        "export const used = 1;\n",
        "export const used = 1;\n",
        { workspaces: ["web"] },
        async (fixture) => {
          await fixture.writeJson("web/package.json", {
            name: "web",
            main: "index.ts",
            scripts: { check: "project-check" },
            devDependencies: { "@tools/runner": "1.0.0" },
          });
          await fixture.write("web/index.ts", "console.log('web');\n");
        },
      );
      const dir = join(run.repositoryRoot, installation, "@tools/runner");
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ bin: { "project-check": "cli.js" } }),
      );
      const result = await deadCodeAdapter.collect({
        ...run,
        target: { id: "web", kind: "workspace", relativeRoot: "web" },
      });
      expect(
        result.targetObservations.map((item) => item.entity?.name),
      ).not.toContain(knipName("@tools/runner"));
      expect(result.dependencyInputs).toBeDefined();
      expect(
        validateDependencyInputs(result.dependencyInputs, run, "knip"),
      ).toBe(true);
    },
  );

  it("recognizes installed command aliases in scripts without hiding unused packages", async () => {
    const run = await context(
      "export const used = 1;\n",
      "export const used = 1;\n",
      {
        scripts: { swarm: "zedbee scan", check: "project-check --all" },
        devDependencies: {
          zedbee: "1.0.0",
          "@tools/runner": "1.0.0",
          unused: "1.0.0",
        },
      },
    );
    for (const [name, bin] of Object.entries({
      zedbee: "./cli.js",
      "@tools/runner": { "project-check": "./cli.js" },
      unused: "./cli.js",
    })) {
      const dir = join(run.repositoryRoot, "node_modules", name);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({ name, bin, scripts: { postinstall: "exit 99" } }),
      );
      await writeFile(
        join(dir, "cli.js"),
        "throw new Error('Project code must not run');\n",
      );
    }
    const result = await deadCodeAdapter.collect(run);
    const names = result.targetObservations.map((item) => item.entity?.name);
    expect(names).toContain(knipName("unused"));
    expect(names).not.toContain(knipName("zedbee"));
    expect(names).not.toContain(knipName("@tools/runner"));
    expect(result.dependencyInputs).toBeDefined();
    expect(validateDependencyInputs(result.dependencyInputs, run, "knip")).toBe(
      true,
    );
    const storeRoot = await createInspectionFixture();
    const cache = new ObservationCacheStore({ root: storeRoot.root });
    let collections = 0;
    const adapter = {
      ...deadCodeAdapter,
      collect: async (input: CheckRunContext) => {
        collections++;
        return deadCodeAdapter.collect(input);
      },
    };
    await dispatchChecks([adapter], run, { cache });
    await dispatchChecks([adapter], run, { cache });
    expect(collections).toBe(1);
    await writeFile(
      join(run.repositoryRoot, "node_modules/zedbee/package.json"),
      JSON.stringify({ name: "zedbee", bin: { renamed: "./cli.js" } }),
    );
    expect(validateDependencyInputs(result.dependencyInputs, run, "knip")).toBe(
      false,
    );
    await dispatchChecks([adapter], run, { cache });
    expect(collections).toBe(2);
  });

  it("matches pinned native Knip for aliases, exports and multiple workspaces", async () => {
    const run = await context(
      "export const used = 1;\n",
      "export const used = 1; export const unused = 2;\n",
      {
        workspaces: ["packages/*"],
        imports: { "#exact": "./src/dependency.ts", "#wild/*": "./src/*.ts" },
      },
      async (fixture) => {
        await fixture.write("src/dependency.ts", "export const value = 1;\n");
        await fixture.writeJson("packages/app/package.json", {
          name: "app",
          private: true,
          exports: "./src/index.ts",
          imports: { "#exact": "./src/lib.ts", "#wild/*": "./src/*.ts" },
        });
        await fixture.write(
          "packages/app/src/index.ts",
          "import { used } from '#exact'; import { value } from '#wild/other'; console.log(used, value);\n",
        );
        await fixture.write(
          "packages/app/src/lib.ts",
          "export const used = 1; export const unused = 2;\n",
        );
        await fixture.write(
          "packages/app/src/other.ts",
          "export const value = 1;\n",
        );
      },
    );
    const cli = join(
      dirname(fileURLToPath(import.meta.resolve("knip"))),
      "../bin/knip.js",
    );
    for (const workspacePath of [".", "packages/app"]) {
      const selection = {
        ...run,
        target: {
          id: workspacePath,
          kind: "workspace" as const,
          relativeRoot: workspacePath,
        },
      };
      const product = await deadCodeAdapter.collect(selection);
      const inspection = run.targetInspection;
      const workspace = inspection.workspaces.find(
        (item) => item.relativeRoot === workspacePath,
      )!;
      const managed = await writeManagedJsonConfig(
        "knip",
        await createManagedKnipConfig(inspection.snapshotRoot, inspection),
      );
      try {
        const native = await execa(
          process.execPath,
          [
            cli,
            "--config",
            managed.path,
            "--directory",
            inspection.snapshotRoot,
            "--workspace",
            workspacePath,
            "--tsConfig",
            ".zedbee-managed-no-tsconfig.json",
            "--reporter",
            "json",
            "--no-progress",
            "--no-config-hints",
            "--no-tag-hints",
            "--no-gitignore",
          ],
          { cwd: inspection.snapshotRoot, reject: false },
        );
        expect([0, 1]).toContain(native.exitCode);
        expect(product.targetObservations).toEqual(
          parseKnipReport(
            JSON.parse(native.stdout),
            new Set([...workspace.sourceFiles, workspace.manifestPath]),
          ),
        );
      } finally {
        await managed.cleanup();
      }
    }
  });
  it("does not store source consumed after the cache key was captured", async () => {
    const run = await context(
      "export const used = 1;\n",
      "export const used = 1; export const unused = 2;\n",
    );
    const cacheRoot = await createInspectionFixture();
    const store = new ObservationCacheStore({ root: cacheRoot.root });
    let stored = 0;
    const adapter = {
      ...deadCodeAdapter,
      collect: async (input: CheckRunContext) => {
        const before = await stat(
          join(input.snapshots.targetDir, "src/lib.ts"),
        );
        await writeFile(
          join(input.snapshots.targetDir, "src/lib.ts"),
          "export const used = 1; export const hidden = 2;\n",
        );
        await utimes(
          join(input.snapshots.targetDir, "src/lib.ts"),
          before.atime,
          before.mtime,
        );
        const collected = await deadCodeAdapter.collect(input);
        expect(
          collected.targetObservations.some(
            (item) => item.entity?.name === knipName("hidden"),
          ),
        ).toBe(true);
        return collected;
      },
    };
    const result = await dispatchChecks([adapter], run, {
      cache: {
        get: (key) => store.get(key),
        set: async (key, value) => {
          stored++;
          await store.set(key, value);
        },
      },
    });
    expect(
      result[0]!.result.findings.some((item) => item.rule === "exports"),
    ).toBe(true);
    expect(stored).toBe(0);
  });
  it("returns cacheable real findings and reuses them across new snapshot roots", async () => {
    const run = await context(
      "export const used = 1;\n",
      "export const used = 1; export const unused = 2;\n",
    );
    const collected = await deadCodeAdapter.collect(run);
    expect(
      collected.targetObservations.some(
        (item) => item.entity?.name === knipName("unused"),
      ),
    ).toBe(true);
    expect(collected.dependencyInputs).toBeDefined();
    const cacheRoot = await createInspectionFixture();
    const cache = new ObservationCacheStore({ root: cacheRoot.root });
    let collections = 0;
    const adapter = {
      ...deadCodeAdapter,
      collect: async (input: CheckRunContext) => {
        collections++;
        return deadCodeAdapter.collect(input);
      },
    };
    const first = await dispatchChecks([adapter], run, { cache });
    const repeat = await dispatchChecks([adapter], run, { cache });
    expect(repeat[0]!.result.findings).toEqual(first[0]!.result.findings);
    expect(collections).toBe(1);
    const other = await context(
      "export const used = 1;\n",
      "export const used = 1; export const unused = 2;\n",
    );
    const rebound = { ...other, repositoryRoot: run.repositoryRoot };
    await dispatchChecks([adapter], rebound, { cache });
    expect(collections).toBe(1);
  });

  it("rechecks missing alias-package guards on a cache hit and after removal", async () => {
    const packageName = "zedbee-knip-guard-fixture";
    const run = await context(
      "export const used = 1;\n",
      "import { value } from '#alias'; export const used = value;\n",
      { imports: { "#alias": packageName } },
    );
    const cacheRoot = await createInspectionFixture();
    const cache = new ObservationCacheStore({ root: cacheRoot.root });
    let collections = 0;
    const adapter = {
      ...deadCodeAdapter,
      collect: async (input: CheckRunContext) => {
        collections++;
        return deadCodeAdapter.collect(input);
      },
    };
    const first = await dispatchChecks([adapter], run, { cache });
    expect(
      first[0]!.result.findings.some((item) => item.rule === "unresolved"),
    ).toBe(true);
    await dispatchChecks([adapter], run, { cache });
    expect(collections).toBe(1);
    const forbiddenPackage = join(
      run.snapshots.targetDir,
      "node_modules",
      packageName,
    );
    await mkdir(forbiddenPackage, { recursive: true });
    await writeFile(
      join(forbiddenPackage, "index.js"),
      "export const value = 1;",
    );
    const denied = await dispatchChecks([adapter], run, { cache });
    expect(denied[0]!.result.status).toBe("incomplete");
    expect(collections).toBe(2);
    await rm(forbiddenPackage, { recursive: true });
    const restored = await dispatchChecks([adapter], run, { cache });
    expect(restored[0]!.result.findings).toEqual(first[0]!.result.findings);
  });

  it("awaits inner worker cleanup when cancelled during analysis", async () => {
    const run = await context(
      "export const used = 1;\n",
      "export const used = 1; export const unused = 2;\n",
    );
    const controller = new AbortController();
    const before = process
      .getActiveResourcesInfo()
      .filter((name) => name === "MessagePort").length;
    const pending = deadCodeAdapter.collect({
      ...run,
      signal: controller.signal,
    });
    const timer = setTimeout(() => controller.abort(), 20);
    try {
      await expect(pending).rejects.toThrow("Dead-code analysis failed.");
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(
      process.getActiveResourcesInfo().filter((name) => name === "MessagePort")
        .length,
    ).toBe(before);
  });
});

describe("deadCodeAdapter", () => {
  describe("package import aliases", () => {
    async function aliasContext(
      imports: Record<string, unknown>,
      specifier = "#alias",
      extra: Parameters<typeof context>[3] = async () => undefined,
    ) {
      return context(
        "export const used = 1;\n",
        `import { value } from ${JSON.stringify(specifier)}; export const used = value;\n`,
        { imports },
        async (fixture) => {
          await fixture.write("src/dependency.ts", "export const value = 1;\n");
          await extra(fixture);
        },
      );
    }

    it.each([
      ["exact", { "#alias": "./src/dependency.ts" }, "#alias"],
      ["wildcard", { "#lib/*": "./src/*.ts" }, "#lib/dependency"],
      ["query", { "#alias": "./src/dependency.ts" }, "#alias?raw"],
      [
        "conditional",
        { "#alias": { node: "./src/dependency.ts", default: "./missing.ts" } },
        "#alias",
      ],
      ["array", { "#alias": [null, "./src/dependency.ts"] }, "#alias"],
    ] as const)("preserves a valid %s alias", async (_, imports, specifier) => {
      const result = await deadCodeAdapter.collect(
        await aliasContext(imports, specifier),
      );
      expect(result.targetObservations).toEqual([]);
    });

    it.each([
      ["package", "host-package", "#alias"],
      ["scoped package", "@host/package/subpath", "#alias"],
      ["builtin-named package", "fs", "#alias"],
      ["hash-named target", "#host", "#alias"],
      ["query spelling", "host-package", "#alias?raw"],
      ["loader spelling", "host-package", "!#alias"],
    ])(
      "refuses an ancestor dependency through a %s alias",
      async (_, destination, specifier) => {
        const packagePath = destination.startsWith("@")
          ? destination.split("/").slice(0, 2).join("/")
          : destination;
        const runContext = await aliasContext(
          { "#alias": destination },
          specifier,
          async (fixture) => {
            await fixture.writeJson(
              `node_modules/${packagePath}/package.json`,
              { name: packagePath, main: "index.js" },
            );
            await fixture.write(
              `node_modules/${packagePath}/index.js`,
              "export const value = 1;\n",
            );
            await fixture.write(
              `node_modules/${packagePath}/subpath.js`,
              "export const value = 1;\n",
            );
          },
        );
        await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
          "Dead-code analysis failed.",
        );
      },
    );

    it("refuses an ancestor dependency selected by a wildcard", async () => {
      const runContext = await aliasContext(
        { "#lib/*": "host-package/*" },
        "#lib/subpath",
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/subpath.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it.each([
      "const value = import('#alias', {});",
      "const value = import.meta.resolve('#alias');",
      "const value = require.resolve('#alias', {});",
      "/** @import { value } from '#alias' */",
      "import { register } from 'node:module'; register('#alias');",
      "import module from 'node:module'; module.register('#alias');",
    ])("checks alias imports in %s", async (source) => {
      const runContext = await context(
        "export const used = 1;\n",
        `${source}\nexport const used = 1;\n`,
        { imports: { "#alias": "host-package" } },
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("refuses a local alias folder whose main redirects into an ignored install", async () => {
      const runContext = await aliasContext(
        { "#alias": "./redirect" },
        "#alias",
        async (fixture) => {
          await fixture.writeJson("redirect/package.json", {
            main: "../node_modules/host-package/index.js",
          });
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("preserves a local alias folder whose main stays inside the snapshot", async () => {
      const runContext = await aliasContext(
        { "#alias": "./redirect" },
        "#alias",
        async (fixture) => {
          await fixture.writeJson("redirect/package.json", {
            main: "../src/dependency.ts",
          });
        },
      );
      expect(
        (await deadCodeAdapter.collect(runContext)).targetObservations,
      ).toEqual([]);
    });

    it("treats dollar characters in wildcard captures literally", async () => {
      const runContext = await aliasContext(
        { "#packages/*": "*" },
        "#packages/host$&package",
        async (fixture) => {
          await fixture.write(
            "node_modules/host$&package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("keeps nearest-package scope and exact mappings ahead of unused wildcards", async () => {
      const runContext = await aliasContext(
        { "#alias": "host-package" },
        "#alias",
        async (fixture) => {
          await fixture.writeJson("src/package.json", {
            imports: { "#*": "host-package", "#alias": "./dependency.ts" },
          });
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      expect(
        (await deadCodeAdapter.collect(runContext)).targetObservations,
      ).toEqual([]);
    });

    it("does not reject inactive conditions or unused array fallbacks", async () => {
      const runContext = await aliasContext(
        {
          "#alias": {
            custom: "host-package",
            default: ["./src/dependency.ts", "host-package"],
          },
        },
        "#alias",
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      expect(
        (await deadCodeAdapter.collect(runContext)).targetObservations,
      ).toEqual([]);
    });

    it("allows an absent package fallback followed by a local alias target", async () => {
      const runContext = await aliasContext({
        "#alias": ["zedbee-absent-alias-package", "./src/dependency.ts"],
      });
      expect(
        (await deadCodeAdapter.collect(runContext)).targetObservations,
      ).toEqual([]);
    });

    it("checks the browser fallback when an alias names a missing .js file beside an existing .ts file", async () => {
      const runContext = await aliasContext(
        { "#alias": { node: "./src/dependency.js", browser: "host-package" } },
        "#alias",
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("checks Knip's browser lookup even when the node-condition file exists", async () => {
      const runContext = await aliasContext(
        { "#alias": { node: "./src/dependency.ts", browser: "host-package" } },
        "#alias",
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("checks the browser fallback when the primary local target is missing", async () => {
      const runContext = await aliasContext(
        { "#alias": { node: "./missing.ts", browser: "host-package" } },
        "#alias",
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/index.js",
            "export const value = 1;\n",
          );
        },
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("honors the most specific wildcard instead of an overridden package mapping", async () => {
      const runContext = await aliasContext(
        { "#lib/*": "host-package/*", "#lib/*.js": "./src/*.ts" },
        "#lib/dependency.js",
        async (fixture) => {
          await fixture.write(
            "node_modules/host-package/dependency.js",
            "export const value = 1;\n",
          );
        },
      );
      expect(
        (await deadCodeAdapter.collect(runContext)).targetObservations,
      ).toEqual([]);
    });

    it.each([
      "../outside.ts",
      "./node_modules/host-package/index.js",
      "./%2e%2e/outside.ts",
    ])("refuses an unsafe alias target %s", async (destination) => {
      await expect(
        deadCodeAdapter.collect(await aliasContext({ "#alias": destination })),
      ).rejects.toThrow("Dead-code analysis failed.");
    });

    it("validates a wildcard capture before using it as a package subpath", async () => {
      const runContext = await aliasContext(
        { "#lib/*": "host-package/*" },
        "#lib/../../outside",
      );
      await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
        "Dead-code analysis failed.",
      );
    });

    it("reports an undefined alias without making the check incomplete", async () => {
      const runContext = await aliasContext({
        "#other": "./src/dependency.ts",
      });
      expect(
        (await deadCodeAdapter.collect(runContext)).targetObservations,
      ).toEqual([
        expect.objectContaining({
          rule: "unresolved",
          entity: expect.objectContaining({ name: knipName("#alias") }),
        }),
      ]);
    });
  });

  it("keeps existing unused exports as debt and attributes a new unused export", async () => {
    const runContext = await context(
      "export const used = 1; export const existing = 2;\n",
      "export const used = 1; export const existing = 2; export const fresh = 3;\n",
    );
    await expect(deadCodeAdapter.inspect(runContext)).resolves.toMatchObject({
      applies: true,
      executionClass: "project-analysis",
      requiresBaseline: true,
      targets: [target],
    });
    expect(await stagedFindings(runContext)).toEqual([
      expect.objectContaining({
        check: "deadCode",
        rule: "exports",
        location: expect.objectContaining({ file: "src/lib.ts" }),
      }),
    ]);
  });

  it("reports a newly unlisted package without executing knip.ts", async () => {
    const runContext = await context(
      "export const used = 1;\n",
      "import value from 'missing-package'; export const used = value;\n",
      { devDependencies: { vite: "7.0.0" } },
      async (fixture) => {
        await fixture.write(
          "knip.ts",
          `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(fixture.root, "KNIP_EXECUTED"))}, 'bad');\n`,
        );
        await fixture.write(
          "vite.config.ts",
          `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(fixture.root, "VITE_EXECUTED"))}, 'bad'); export default {};\n`,
        );
      },
    );
    expect(await stagedFindings(runContext)).toEqual(
      expect.arrayContaining([expect.objectContaining({ rule: "unlisted" })]),
    );
    for (const root of [
      runContext.snapshots.baselineDir,
      runContext.snapshots.targetDir,
      runContext.repositoryRoot,
    ]) {
      for (const marker of ["KNIP_EXECUTED", "VITE_EXECUTED"]) {
        await expect(access(join(root, marker))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
    }
  });

  it("attributes a dependency made unused by staged source", async () => {
    const runContext = await context(
      "import leftPad from 'left-pad'; export const used = leftPad;\n",
      "export const used = 1;\n",
      { dependencies: { "left-pad": "1.3.0" } },
    );
    expect(await stagedFindings(runContext)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "dependencies",
          location: expect.objectContaining({ file: "package.json" }),
          attribution: expect.objectContaining({
            staged: true,
            evidence: expect.arrayContaining(["project-delta"]),
          }),
        }),
      ]),
    );
  });

  it("completes a staged manifest change while retaining old and newly unused dependencies", async () => {
    const original = await context(
      "export const used = 1;\n",
      "export const used = 1;\n",
      { dependencies: { "left-pad": "1.3.0" } },
    );
    await writeFile(
      join(original.snapshots.targetDir, "package.json"),
      JSON.stringify({
        name: "fixture",
        private: true,
        main: "src/index.ts",
        dependencies: { "left-pad": "1.3.0", "is-number": "7.0.0" },
      }),
    );
    const runContext = {
      ...original,
      changeSet: changes("package.json"),
      targetInspection: await inspectRepository(original.snapshots.targetDir),
    };

    const [execution] = await dispatchChecks([deadCodeAdapter], runContext);

    expect(execution?.result.status).toBe("completed");
    expect(execution?.result.findings).toHaveLength(2);
    expect(execution?.result.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "dependencies",
          location: expect.objectContaining({ file: "package.json" }),
          attribution: expect.objectContaining({ staged: false }),
        }),
        expect.objectContaining({
          rule: "dependencies",
          location: expect.objectContaining({ file: "package.json" }),
          attribution: expect.objectContaining({
            staged: true,
            evidence: expect.arrayContaining(["project-delta"]),
          }),
        }),
      ]),
    );
  });

  it("keeps the same unused export as baseline debt when its line moves", async () => {
    const runContext = await context(
      "export const used = 1; export const existing = 2;\n",
      "// staged comment\nexport const used = 1; export const existing = 2;\n",
    );
    expect(await stagedFindings(runContext)).toEqual([]);
  });

  it("fails closed when a relative import escapes the snapshot", async () => {
    const runContext = await context(
      "export const used = 1;\n",
      "import '../../outside.js'; export const used = 1;\n",
    );
    await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
      "Dead-code analysis failed.",
    );
  });

  it("fails closed when an import type escapes the snapshot", async () => {
    const runContext = await context(
      "export const used = 1;\n",
      "type Escaped = import('../../outside.js').Value; export const used: Escaped | number = 1;\n",
    );
    await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
      "Dead-code analysis failed.",
    );
  });

  it("fails closed instead of resolving an ancestor node_modules package", async () => {
    const runContext = await context(
      "export const used = 1;\n",
      "import value from 'host-package'; export const used = value;\n",
      {},
      async (fixture) => {
        await fixture.write(
          "node_modules/host-package/index.js",
          "export default 'outside snapshot inventory';\n",
        );
      },
    );
    await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
      "Dead-code analysis failed.",
    );
  });

  it("fails closed when require.resolve targets ancestor node_modules", async () => {
    const runContext = await context(
      "export const used = 1;\n",
      "export const used = require.resolve('host-package');\n",
      {},
      async (fixture) => {
        await fixture.write(
          "node_modules/host-package/index.js",
          "export default 'outside snapshot inventory';\n",
        );
      },
    );
    await expect(deadCodeAdapter.collect(runContext)).rejects.toThrow(
      "Dead-code analysis failed.",
    );
  });

  it("fails closed when already cancelled", async () => {
    const runContext = await context(
      "export const used = 1;\n",
      "export const used = 1; export const fresh = 2;\n",
    );
    const controller = new AbortController();
    controller.abort();
    await expect(
      deadCodeAdapter.collect({ ...runContext, signal: controller.signal }),
    ).rejects.toThrow("Dead-code analysis failed.");
  });
});

describe("captured Next framework entries", () => {
  it.each(["./route-lib.js", "@/route-lib.js"])(
    "keeps grouped dynamic routes reachable through %s while reporting library exports and orphans",
    async (specifier) => {
      const run = await context(
        "export const used = 1;",
        "export const used = 1;",
        { dependencies: { next: "16.0.0", unrelated: "1.0.0" } },
        async (fixture) => {
          await fixture.writeJson("tsconfig.json", {
            compilerOptions: { baseUrl: ".", paths: { "@/*": ["src/*"] } },
          });
          await fixture.write(
            "src/app/(group)/[id]/page.tsx",
            `export { default } from '${specifier.startsWith("@") ? specifier : "../../../route-lib.js"}';`,
          );
          await fixture.write(
            "src/route-lib.ts",
            "export default function Page() { return null; }\nexport const unusedRouteExport = 1;",
          );
          await fixture.write("src/orphan.ts", "export const orphan = 1;");
        },
      );
      const result = await deadCodeAdapter.collect(run);
      const observations = result.targetObservations;
      expect(
        observations.some(
          (item) => item.location?.file === "src/app/(group)/[id]/page.tsx",
        ),
      ).toBe(false);
      expect(
        observations.some(
          (item) =>
            item.location?.file === "src/route-lib.ts" &&
            item.entity?.name === knipName("unusedRouteExport"),
        ),
      ).toBe(true);
      expect(
        observations.some((item) => item.location?.file === "src/orphan.ts"),
      ).toBe(true);
      expect(
        observations.some((item) => item.entity?.name === knipName("next")),
      ).toBe(false);
      expect(
        observations.some(
          (item) => item.entity?.name === knipName("unrelated"),
        ),
      ).toBe(true);
    },
  );

  it.each(["js", "mjs", "cjs", "ts", "mts"])(
    "treats next.config.%s as inert source and follows its imports",
    async (extension) => {
      const marker = join((await createInspectionFixture()).root, "executed");
      const run = await context(
        "export const used = 1;",
        "export const used = 1;",
        {
          dependencies: { next: "16.0.0", unrelated: "1.0.0" },
          scripts: { postinstall: `touch ${marker}` },
        },
        async (fixture) => {
          await fixture.write(
            `next.config.${extension}`,
            `import { writeFileSync } from 'node:fs'; import { value } from './config-helper.js'; writeFileSync(${JSON.stringify(marker)}, 'bad'); export default {value};`,
          );
          await fixture.write(
            "config-helper.ts",
            "export const value = 1; export const unusedConfigExport = 2;",
          );
          await fixture.write(
            "next-env.d.ts",
            '/// <reference types="next" />',
          );
        },
      );
      const observations = (await deadCodeAdapter.collect(run))
        .targetObservations;
      expect(
        observations.some(
          (item) => item.location?.file === `next.config.${extension}`,
        ),
      ).toBe(false);
      expect(
        observations.some(
          (item) => item.entity?.name === knipName("unusedConfigExport"),
        ),
      ).toBe(true);
      expect(
        observations.some((item) => item.entity?.name === knipName("next")),
      ).toBe(false);
      expect(
        observations.some(
          (item) => item.entity?.name === knipName("unrelated"),
        ),
      ).toBe(true);
      await expect(access(marker)).rejects.toThrow();
    },
  );
});

it("uses selected snapshot routes instead of contradictory live Next configuration", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { dependencies: { next: "16" } },
    async (fixture) => {
      await fixture.write(
        "route-helper.ts",
        "export const value=1; export const unusedSelectedExport=2;",
      );
      await fixture.write("orphan.ts", "export const orphan=1;");
    },
  );
  await writeFile(
    join(run.snapshots.targetDir, "package.json"),
    JSON.stringify({ name: "fixture", dependencies: { next: "16" } }),
  );
  await mkdir(join(run.snapshots.targetDir, "app"), { recursive: true });
  await writeFile(
    join(run.snapshots.targetDir, "app/page.tsx"),
    "import {value} from '../route-helper.js'; export default value;",
  );
  await writeFile(
    join(run.repositoryRoot, "package.json"),
    JSON.stringify({ name: "live", dependencies: { other: "1" } }),
  );
  await writeFile(
    join(run.repositoryRoot, "next.config.js"),
    "throw new Error('live config must not run');",
  );
  const result = await deadCodeAdapter.collect({
    ...run,
    targetInspection: await inspectRepository(run.snapshots.targetDir),
  });
  expect(
    result.baselineObservations.some(
      (item) =>
        item.location?.file === "route-helper.ts" && item.rule === "files",
    ),
  ).toBe(true);
  expect(
    result.targetObservations.some(
      (item) =>
        item.location?.file === "route-helper.ts" && item.rule === "files",
    ),
  ).toBe(false);
  expect(
    result.targetObservations.some(
      (item) => item.entity?.name === knipName("unusedSelectedExport"),
    ),
  ).toBe(true);
  expect(
    result.targetObservations.some(
      (item) => item.location?.file === "orphan.ts",
    ),
  ).toBe(true);
  const reverse = await deadCodeAdapter.collect({
    ...run,
    snapshots: {
      ...run.snapshots,
      baselineDir: run.snapshots.targetDir,
      targetDir: run.snapshots.baselineDir,
    },
    baselineInspection: await inspectRepository(run.snapshots.targetDir),
    targetInspection: run.baselineInspection,
  });
  expect(
    reverse.targetObservations.some(
      (item) =>
        item.location?.file === "route-helper.ts" && item.rule === "files",
    ),
  ).toBe(true);
});

it("isolates sibling framework detection and honors empty root shadowing through the worker", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { workspaces: ["web", "plain"] },
    async (fixture) => {
      await fixture.writeJson("web/package.json", {
        name: "web",
        dependencies: { next: "16" },
      });
      await fixture.writeJson("plain/package.json", { name: "plain" });
      await mkdir(join(fixture.root, "web/app"), { recursive: true });
      await fixture.write("web/src/app/page.tsx", "export default 1;");
      await fixture.write(
        "web/src/pages/index.tsx",
        "import {value} from '../../helper.js'; export default value;",
      );
      await fixture.write(
        "web/helper.ts",
        "export const value=1; export const unusedSiblingExport=2;",
      );
      await fixture.write("plain/app/page.tsx", "export default 1;");
    },
  );
  const web = (
    await deadCodeAdapter.collect({
      ...run,
      target: { id: "web", kind: "workspace", relativeRoot: "web" },
    })
  ).targetObservations;
  expect(
    web.some(
      (item) =>
        item.location?.file === "web/src/app/page.tsx" && item.rule === "files",
    ),
  ).toBe(true);
  expect(
    web.some((item) => item.location?.file === "web/src/pages/index.tsx"),
  ).toBe(false);
  expect(
    web.some((item) => item.entity?.name === knipName("unusedSiblingExport")),
  ).toBe(true);
  const plain = (
    await deadCodeAdapter.collect({
      ...run,
      target: { id: "plain", kind: "workspace", relativeRoot: "plain" },
    })
  ).targetObservations;
  expect(
    plain.some(
      (item) =>
        item.location?.file === "plain/app/page.tsx" && item.rule === "files",
    ),
  ).toBe(true);
});

it("keeps captured Vite modules and their imports reachable while preserving orphan and unused-export findings", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { devDependencies: { vite: "7", "unused-plugin": "1" } },
    async (f) => {
      await f.write(
        "index.html",
        '<script type="module" src="/src/bootstrap.tsx?version=1#start"></script>',
      );
      await f.write(
        "src/bootstrap.tsx",
        'import {value} from "./reachable.js"; console.log(value);',
      );
      await f.write(
        "src/reachable.ts",
        "export const value=1; export const unusedViteExport=2;",
      );
      await f.write("src/orphan.ts", "export const orphan=1;");
      await f.write(
        "vite.config.ts",
        'import {value} from "./config-helper.js"; export default {value};',
      );
      await f.write("config-helper.ts", "export const value=1;");
    },
  );
  const result = await deadCodeAdapter.collect(run);
  const observations = result.targetObservations;
  for (const file of [
    "src/bootstrap.tsx",
    "config-helper.ts",
    "vite.config.ts",
  ])
    expect(observations.some((item) => item.location?.file === file)).toBe(
      false,
    );
  expect(
    observations.some(
      (item) => item.entity?.name === knipName("unusedViteExport"),
    ),
  ).toBe(true);
  expect(
    observations.some((item) => item.location?.file === "src/orphan.ts"),
  ).toBe(true);
  expect(
    observations.some((item) => item.entity?.name === knipName("vite")),
  ).toBe(false);
  expect(
    observations.some(
      (item) => item.entity?.name === knipName("unused-plugin"),
    ),
  ).toBe(true);
  expect(result.dependencyInputs?.probes).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ path: "target:index.html", kind: "file" }),
      expect.objectContaining({ path: "target:vite.config.ts", kind: "file" }),
      expect.objectContaining({
        path: "target:vite.config.js",
        kind: "missing",
      }),
    ]),
  );
  expect(validateDependencyInputs(result.dependencyInputs, run, "knip")).toBe(
    true,
  );
  await writeFile(
    join(run.snapshots.targetDir, "index.html"),
    '<script type=module src="/src/orphan.ts"></script>',
  );
  expect(validateDependencyInputs(result.dependencyInputs, run, "knip")).toBe(
    false,
  );
});

it("accepts a newly configured explicit entry absent from baseline while validating the staged side", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    {},
    async (f) => {
      await f.write("src/new-start.ts", "console.log(1);");
    },
  );
  await rm(join(run.snapshots.baselineDir, "src/new-start.ts"));
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "thorough",
    checks: { deadCode: { entryPoints: ["src/new-start.ts"] } },
  });
  const result = await deadCodeAdapter.collect({
    ...run,
    config,
    policy: config.checks.deadCode,
    baselineInspection: await inspectRepository(run.snapshots.baselineDir),
  });
  expect(
    result.targetObservations.some(
      (item) => item.location?.file === "src/new-start.ts",
    ),
  ).toBe(false);
});

it("roots contained HTML source symlinks without inventing a cross-workspace entry", async () => {
  const run = await context(
    "export const used=1;",
    "export const used=1;",
    { devDependencies: { vite: "7" } },
    async (f) => {
      await f.write(
        "index.html",
        '<script type=module src="/src/alias.ts"></script>',
      );
      await f.write("src/bootstrap.ts", "console.log(1);");
      await f.symlink("bootstrap.ts", "src/alias.ts");
    },
  );
  const result = await deadCodeAdapter.collect(run);
  expect(
    result.targetObservations.filter(
      (item) =>
        item.rule === "files" &&
        ["src/alias.ts", "src/bootstrap.ts"].includes(
          item.location?.file ?? "",
        ),
    ),
  ).toEqual([]);
});
