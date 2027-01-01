import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { expect, it } from "vitest";
import { realpath } from "node:fs/promises";
import { createInspectionFixture } from "../../project/fixture.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { isIndependentOfChanges } from "../../../../src/core/checks/compiler/reach/independence.js";
import { loadSnapshotProjectSet } from "../../../../src/core/checks/compiler/projects.js";
import { CapturedDependencies } from "../../../../src/core/checks/cache/captured-dependencies.js";
import { assertRequiredInstallation } from "../../../../src/core/checks/compiler/required-installation.js";
import type { InspectionContext } from "../../../../src/core/checks/contract/adapter.js";
import { classifyCompilerChanges } from "../../../../src/core/checks/compiler/change-inputs.js";
import { createCompilerConfigurationInputResolver } from "../../../../src/core/checks/compiler/config/configuration-paths.js";

async function comparison(kind: string) {
  const makeFixture = async () => {
    const f = await createInspectionFixture();
    return { ...f, root: await realpath(f.root) };
  };
  const [live, before, after] = await Promise.all([
    makeFixture(),
    makeFixture(),
    makeFixture(),
  ]);
  for (const [index, f] of [live, before, after].entries()) {
    await f.writeJson("package.json", { workspaces: ["extension", "web"] });
    for (const name of ["extension", "web"])
      await f.writeJson(`${name}/package.json`, { name });
    const options: Record<string, unknown> = {
      types: [],
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["es5"],
      baseUrl: ".",
      paths: { cross: ["../web/shared"] },
    };
    const paths = options.paths as Record<string, string[]>;
    let source = "export const value: Shared = 1;";
    let shared = `declare global {type Shared=${index === 2 ? "string" : "number"};} export {};`;
    if (kind === "jsdoc") {
      options.allowJs = true;
      source =
        'import {value} from "./bridge.js"; export const n:number=value;';
      await f.write(
        "extension/bridge.js",
        '/** @type {import("cross").T} */ export const value=/** @type {any} */ (0);',
      );
      shared = `export type T=${index === 2 ? "string" : "number"};`;
    } else if (kind === "helpers") {
      options.importHelpers = true;
      paths.tslib = ["../web/shared"];
    } else if (kind === "jsx") {
      options.jsx = "react-jsx";
      paths["react/jsx-runtime"] = ["../web/shared"];
    } else if (kind === "builtin") {
      paths.fs = ["../web/shared"];
      source = 'import {v} from "fs"; export const n:number=v;';
      shared = `export const v=${index === 2 ? '"s"' : "3"};`;
    } else if (kind === "manifest-fallback") {
      source = 'import {v} from "cross"; export const n:number=v;';
      shared = `export const v=${index === 2 ? '"s"' : "3"};`;
      paths.cross = ["../web/impl", "./fallback"];
      await f.write("extension/fallback.ts", "export const v=3;");
      await f.writeJson("web/impl/package.json", { types: "../shared.ts" });
    } else if (kind === "manifest") {
      source = 'import {v} from "./impl"; export const n:number=v;';
      shared = `export const v=${index === 2 ? '"s"' : "3"};`;
      await f.write("extension/impl/index.ts", "export const v=3;");
      await f.writeJson("extension/impl/package.json", {
        types: "../../web/shared.ts",
      });
    }
    await f.writeJson("extension/tsconfig.json", {
      compilerOptions: options,
      include: ["**/*.ts", "*.js"],
    });
    await f.writeJson("web/tsconfig.json", {
      compilerOptions: { types: [], lib: ["es5"] },
      include: ["*.ts"],
    });
    await f.write("extension/main.ts", source);
    await f.write("web/shared.ts", shared);
  }
  if (kind === "builtin") {
    await live.writeJson("extension/node_modules/@types/node/package.json", {
      name: "@types/node",
      types: "index.d.ts",
    });
    await live.write(
      "extension/node_modules/@types/node/index.d.ts",
      "export {};",
    );
  }
  const baselineInspection = await inspectRepository(before.root);
  const targetInspection = await inspectRepository(after.root);
  const workspace = targetInspection.workspaces.find(
    (w) => w.relativeRoot === "extension",
  )!;
  const context: InspectionContext = {
    repositoryRoot: live.root,
    baselineInspection,
    targetInspection,
    config: resolveConfig({ schemaVersion: 2 }),
    signal: new AbortController().signal,
    changeSet: {
      isEmpty: false,
      files: new Map([
        [
          "web/shared.ts",
          { path: "web/shared.ts", status: "modified", addedRanges: [] },
        ],
      ]),
      containsAddedLine: () => false,
    },
  };
  return { live, before, after, workspace, context };
}

it.each([
  "jsdoc",
  "helpers",
  "jsx",
  "builtin",
  "manifest",
  "manifest-fallback",
])(
  "retains the broad compiler's new assignment error through %s",
  async (kind) => {
    const { live, before, after, workspace, context } = await comparison(kind);
    const codes = [];
    for (const f of [before, after]) {
      const inspection = await inspectRepository(f.root);
      const project = await loadSnapshotProjectSet({
        snapshotRoot: f.root,
        repositoryRoot: live.root,
        workspace: inspection.workspaces.find(
          (w) => w.relativeRoot === "extension",
        )!,
      });
      codes.push(
        project.programs
          .flatMap((p) => p.getSemanticDiagnostics())
          .filter((d) => d.file?.fileName.endsWith("/extension/main.ts"))
          .map((d) => d.code),
      );
    }
    expect(codes[0]).not.toContain(2322);
    expect(codes[1]).toContain(2322);
    expect(await isIndependentOfChanges(context, workspace)).toBe(false);
  },
);

it("does not establish sibling importer readiness with a different workspace's package", async () => {
  const { live, before, context } = await comparison("readiness");
  await before.writeJson("extension/package.json", {
    name: "extension",
    dependencies: { pkg: "1" },
  });
  await before.write(
    "extension/main.ts",
    'import {v} from "pkg"; import {w} from "../web/shared"; export const x=v+w;',
  );
  await before.write(
    "web/shared.ts",
    'import {v} from "pkg"; export const w=v;',
  );
  await live.writeJson("extension/node_modules/pkg/package.json", {
    name: "pkg",
    types: "index.d.ts",
  });
  await live.write(
    "extension/node_modules/pkg/index.d.ts",
    "export declare const v:number;",
  );
  const inspection = await inspectRepository(before.root),
    workspace = inspection.workspaces.find(
      (w) => w.relativeRoot === "extension",
    )!;
  const dependencies = new CapturedDependencies({
    repositoryRoot: live.root,
    snapshots: { baselineDir: before.root, targetDir: before.root },
  });
  const { programs } = await loadSnapshotProjectSet({
    snapshotRoot: before.root,
    repositoryRoot: live.root,
    workspace,
    dependencies,
  });
  await expect(
    assertRequiredInstallation({
      programs,
      inspection,
      workspace,
      repositoryRoot: context.repositoryRoot,
      dependencies,
      side: "baseline",
    }),
  ).rejects.toMatchObject({ code: "COMPARISON_INSTALLATION_UNAVAILABLE" });
});

it("falls back before acquiring metadata for too many workspaces", async () => {
  const { context, workspace } = await comparison("workspace-limit");
  const inspection = {
    ...context.targetInspection,
    workspaces: Array.from(
      { length: LIMITS.compilerScope.workspaces + 1 },
      (_, i) => ({
        ...workspace,
        relativeRoot: `group-${i}`,
        manifestPath: `group-${i}/package.json`,
      }),
    ),
  };
  const result = await classifyCompilerChanges({
    ...context,
    baselineInspection: inspection,
    targetInspection: inspection,
  });
  expect(result).toMatchObject({
    complete: false,
    requiresBroadComparison: true,
  });
});

it("bounds candidate metadata requests before traversing a large extends list", async () => {
  const { before, workspace } = await comparison("metadata-limit");
  await before.writeJson("extension/tsconfig.json", {
    extends: Array.from({ length: 1024 }, (_, i) => `./missing-${i}`),
  });
  const result = await createCompilerConfigurationInputResolver(before.root)(
    workspace,
  );
  expect(result.complete).toBe(false);
  expect(result.paths.size).toBeLessThanOrEqual(193);
});
