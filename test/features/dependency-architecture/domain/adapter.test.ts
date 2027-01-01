import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { dependencyArchitectureAdapter } from "../../../../src/features/dependency-architecture/domain/adapter.js";
import { DEPENDENCY_RULE_NAMES } from "../../../../src/features/dependency-architecture/domain/rules.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import * as readJson from "../../../../src/core/files/read-json.js";
import {
  createInspectionFixture,
  createInspectionFixtures,
} from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import {
  target,
  changes,
  edgeContext,
  stagedFindings,
} from "./adapter-fixture.js";

async function cycleContext(): Promise<CheckRunContext> {
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", { name: "fixture", private: true });
    await fixture.writeJson("tsconfig.json", {
      compilerOptions: { module: "NodeNext", moduleResolution: "NodeNext" },
      include: ["src"],
    });
    await fixture.write(
      "src/a.ts",
      "import { b } from './b.js'; export const a = b;\n",
    );
    await fixture.write(
      "src/b.ts",
      "import { a } from './a.js'; export const b = a;\n",
    );
    await fixture.write(
      "src/d.ts",
      "import { c } from './c.js'; export const d = c;\n",
    );
  }
  await baseline.write("src/c.ts", "export const c = 1;\n");
  await staged.write(
    "src/c.ts",
    "import { d } from './d.js'; export const c = d;\n",
  );
  await live.write("src/c.ts", "export const c = 'live';\n");
  const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    repositoryRoot: live.root,
    changeSet: changes("src/c.ts"),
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
}

describe("dependencyArchitectureAdapter", () => {
  it("releases each workspace manifest before reading the next one", async () => {
    const context = await edgeContext(
      "export const changed = 2;\n",
      async (fixture) => {
        for (const name of ["alpha", "beta", "gamma"]) {
          await fixture.writeJson(`packages/${name}/package.json`, { name });
          await fixture.write(
            `packages/${name}/index.js`,
            "export const value = 1;\n",
          );
        }
      },
    );
    expect(context.targetInspection.workspaces.length).toBeGreaterThan(1);
    let active = 0;
    let peak = 0;
    const read = readJson.readJsonData;
    const spy = vi
      .spyOn(readJson, "readJsonData")
      .mockImplementation(async (...args) => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          await new Promise<void>((resolve) => setImmediate(resolve));
          return await read(...args);
        } finally {
          active -= 1;
        }
      });
    try {
      await dependencyArchitectureAdapter.collect(context);
      expect(peak).toBe(1);
      expect(active).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps an existing cycle as debt and attributes only a newly closed cycle", async () => {
    const context = await cycleContext();
    await expect(
      dependencyArchitectureAdapter.inspect(context),
    ).resolves.toMatchObject({
      applies: true,
      executionClass: "project-analysis",
      requiresBaseline: true,
      targets: [target],
    });

    const findings = await stagedFindings(context);
    expect(findings).toEqual([
      expect.objectContaining({
        rule: DEPENDENCY_RULE_NAMES.circular,
        location: { file: "src/c.ts" },
        attribution: expect.objectContaining({
          kind: "baseline-comparison",
          staged: true,
        }),
      }),
    ]);
    expect(JSON.stringify(findings)).not.toContain("live");
  });

  it("attributes an unresolved changed import", async () => {
    const context = await edgeContext(
      "import missing from './missing.js'; export const changed = missing;\n",
      async () => undefined,
    );
    expect(await stagedFindings(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: DEPENDENCY_RULE_NAMES.unresolved,
          location: { file: "src/changed.ts" },
        }),
      ]),
    );
  });

  it.each(["../missing.js", "../other/missing.js"])(
    "attributes an unresolved import of %s from a parent folder",
    async (specifier) => {
      const context = await edgeContext(
        `import missing from '${specifier}'; export const changed = missing;\n`,
        () => Promise.resolve(),
      );
      expect(await stagedFindings(context)).toEqual([
        expect.objectContaining({
          rule: DEPENDENCY_RULE_NAMES.unresolved,
          location: { file: "src/changed.ts" },
        }),
      ]);
    },
  );

  it("leaves an old unresolved import from a parent folder alone", async () => {
    const context = await edgeContext(
      "export const changed = 2;\n",
      (fixture) =>
        fixture.write(
          "src/old.ts",
          "import { made } from '../generated/made.js'; export const old = made;\n",
        ),
    );
    expect(await stagedFindings(context)).toEqual([]);
  });

  it("attributes a new production-to-test edge", async () => {
    const context = await edgeContext(
      "import { helper } from '../test/helper.js'; export const changed = helper;\n",
      (fixture) =>
        fixture.write("test/helper.ts", "export const helper = 1;\n"),
    );
    expect(await stagedFindings(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: DEPENDENCY_RULE_NAMES.sourceToTest }),
      ]),
    );
  });

  it("attributes a production import declared only as a dev dependency", async () => {
    const context = await edgeContext(
      "import { describe } from 'vitest'; export const changed = describe;\n",
      async () => undefined,
    );
    expect(await stagedFindings(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: DEPENDENCY_RULE_NAMES.productionToDev,
        }),
      ]),
    );
  });

  it("attributes an imported package missing from the manifest", async () => {
    const context = await edgeContext(
      "import leftPad from 'left-pad'; export const changed = leftPad;\n",
      async () => undefined,
      {},
    );
    expect(await stagedFindings(context)).toEqual([
      expect.objectContaining({
        rule: DEPENDENCY_RULE_NAMES.missingDependency,
        location: { file: "src/changed.ts" },
      }),
    ]);
  });

  it("does not report an installed-package resolution failure for a declared production dependency", async () => {
    const context = await edgeContext(
      "import leftPad from 'left-pad'; export const changed = leftPad;\n",
      async () => undefined,
      { dependencies: { "left-pad": "1.3.0" } },
    );
    expect(await stagedFindings(context)).toEqual([]);
  });

  it("does not classify Node built-ins or TypeScript path aliases as packages", async () => {
    const builtIn = await edgeContext(
      "import { readFile } from 'node:fs/promises'; export const changed = readFile;\n",
      async () => undefined,
    );
    expect(await stagedFindings(builtIn)).toEqual([]);

    const alias = await edgeContext(
      "import { helper } from 'utils/helper'; export const changed = helper;\n",
      async (fixture) => {
        await fixture.writeJson("tsconfig.json", {
          compilerOptions: {
            baseUrl: ".",
            paths: { "utils/*": ["src/utils/*"] },
          },
          include: ["src"],
        });
        await fixture.write(
          "src/utils/helper.ts",
          "export const helper = 1;\n",
        );
      },
    );
    expect(await stagedFindings(alias)).toEqual([]);
  });

  it("does not treat a test colocated under src as production code", async () => {
    const context = await edgeContext(
      "import { helper } from '../test/helper.js'; export const changed = helper;\n",
      (fixture) =>
        fixture.write("test/helper.ts", "export const helper = 1;\n"),
      {},
      "src/component.test.ts",
    );
    expect(await stagedFindings(context)).toEqual([]);
  });

  it("fails closed before Dependency Cruiser can follow an escaping import", async () => {
    const context = await edgeContext(
      "import value from '../../outside.js'; export const changed = value;\n",
      async () => undefined,
    );
    await expect(
      dependencyArchitectureAdapter.collect(context),
    ).rejects.toThrow("This file has an import that leaves the repository");
  });

  it("fails closed on a TypeScript config that extends outside the snapshot", async () => {
    const context = await edgeContext(
      "export const changed = 1;\n",
      (fixture) =>
        fixture.writeJson("tsconfig.json", { extends: "../outside.json" }),
    );
    await expect(
      dependencyArchitectureAdapter.collect(context),
    ).rejects.toThrow("It names a path that is outside the repository");
  });

  it.each(["deleted", "renamed"] as const)(
    "attributes a broken import when a source is %s",
    async (status) => {
      const { baseline, staged, live } = await createInspectionFixtures();
      for (const fixture of [baseline, staged, live]) {
        await fixture.writeJson("package.json", { name: "fixture" });
        await fixture.write(
          "src/consumer.ts",
          "import { removed } from './removed.js'; export const value = removed;\n",
        );
      }
      await baseline.write("src/removed.ts", "export const removed = 1;\n");
      await live.write("src/removed.ts", "export const removed = 1;\n");
      const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
      if (status === "renamed")
        await staged.write("src/renamed.ts", "export const removed = 1;\n");
      const deletedFiles = new Map([
        [
          status === "deleted" ? "src/removed.ts" : "src/renamed.ts",
          {
            path: status === "deleted" ? "src/removed.ts" : "src/renamed.ts",
            ...(status === "renamed" ? { previousPath: "src/removed.ts" } : {}),
            status,
            addedRanges: [],
          },
        ],
      ]);
      const context: CheckRunContext = {
        repositoryRoot: live.root,
        changeSet: {
          files: deletedFiles,
          isEmpty: false,
          containsAddedLine: () => false,
        },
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
      expect(await stagedFindings(context)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ rule: DEPENDENCY_RULE_NAMES.unresolved }),
        ]),
      );
    },
  );

  it("reports an introduced self-import as a real finding", async () => {
    const context = await edgeContext(
      "import { changed } from './changed.js'; export { changed };\n",
      async () => undefined,
    );
    expect(await stagedFindings(context)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: DEPENDENCY_RULE_NAMES.circular }),
      ]),
    );
  });

  it("fails closed before running when cancelled", async () => {
    const context = await cycleContext();
    const controller = new AbortController();
    controller.abort();
    await expect(
      dependencyArchitectureAdapter.collect({
        ...context,
        signal: controller.signal,
      }),
    ).rejects.toThrow("Dependency architecture analysis failed.");
  });
});

describe("native dependency analyzer link boundary", () => {
  it("rejects unavailable links before native resolution can read an external directory", async () => {
    const fixture = await createInspectionFixture();
    const outside = await createInspectionFixture();
    await fixture.writeJson("web/package.json", { name: "web" });
    await fixture.write(
      "web/main.js",
      "import { value } from '../runtime/private.js'; export { value };\n",
    );
    await outside.write(
      "private.js",
      "export const value = 'private external contents';\n",
    );
    await fixture.symlink(outside.root, "runtime");
    const inspection = await inspectRepository(fixture.root);
    const original = await cycleContext();
    const context: CheckRunContext = {
      ...original,
      snapshots: {
        ...original.snapshots,
        baselineDir: fixture.root,
        targetDir: fixture.root,
      },
      baselineInspection: inspection,
      targetInspection: inspection,
      target: { id: "web", kind: "workspace", relativeRoot: "web" },
      changeSet: changes("web/main.js"),
    };
    const outsideReads: string[] = [];
    const readFileSync = fs.readFileSync;
    const spy = vi
      .spyOn(fs, "readFileSync")
      .mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
        const path = String(args[0]);
        if (
          path.includes("runtime/private.js") ||
          path === join(outside.root, "private.js")
        )
          outsideReads.push(path);
        return readFileSync(...args);
      });
    syncBuiltinESMExports();
    try {
      const result = await dependencyArchitectureAdapter
        .collect(context)
        .catch((error) => error);
      expect(outsideReads).toEqual([]);
      expect(result).toMatchObject({
        name: "CheckIncompleteError",
        code: "DEPENDENCY_ARCHITECTURE_UNSAFE_LINK",
        path: "runtime",
      });
    } finally {
      spy.mockRestore();
      syncBuiltinESMExports();
    }
  });
});
