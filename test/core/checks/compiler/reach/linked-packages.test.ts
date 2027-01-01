import { mkdir, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { isIndependentOfChanges } from "../../../../../src/core/checks/compiler/reach/independence.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../../project/fixture.js";

const CHANGED = "packages/core";

interface Layout {
  /** Files to add to, or replace in, three packages without imports. */
  readonly files: Record<string, string | object>;
  /** Folder links to add, by path. */
  readonly links?: Record<string, string>;
  /** The package that holds the change, when it is not `core`. */
  readonly changed?: string;
}

/** Packages `app`, `lib` and `core`, linked as npm does. `core` changes. */
async function isAppIndependent({
  files,
  links = {},
  changed = CHANGED,
}: Layout) {
  const fixture = await createInspectionFixture();
  const roots = ["packages/app", "packages/lib", changed];
  const defaults: Record<string, string | object> = {
    "package.json": { workspaces: roots },
  };
  for (const root of roots) {
    defaults[`${root}/package.json`] = { name: `@x/${root.split("/").pop()}` };
    defaults[`${root}/tsconfig.json`] = {
      compilerOptions: { types: [] },
      include: ["src"],
    };
    defaults[`${root}/src/index.ts`] = "export const value = 1;";
  }
  for (const [path, content] of Object.entries({ ...defaults, ...files }))
    await fixture.write(
      path,
      typeof content === "string" ? content : JSON.stringify(content),
    );
  for (const [path, target] of Object.entries(links))
    await fixture.symlink(target, path);
  for (const root of roots) {
    const link = join(fixture.root, `node_modules/@x/${root.split("/").pop()}`);
    await mkdir(dirname(link), { recursive: true });
    await symlink(join(fixture.root, root), link);
  }
  const inspection = await inspectRepository(fixture.root);
  const path = `${changed}/src/index.ts`;
  return isIndependentOfChanges(
    {
      repositoryRoot: fixture.root,
      baselineInspection: inspection,
      targetInspection: inspection,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: {
        isEmpty: false,
        files: new Map([[path, { path, status: "modified", addedRanges: [] }]]),
        containsAddedLine: () => false,
      },
    },
    inspection.workspaces.find((w) => w.relativeRoot === "packages/app")!,
  );
}

const APP = "packages/app/src/index.ts";
const PLUGIN = "packages/lib/plugins/core";

it.each<[string, Layout]>([
  ["imports it", { files: { [APP]: 'import "@x/core";' } }],
  [
    "imports a package that imports it",
    {
      files: {
        [APP]: 'import "@x/lib";',
        "packages/lib/src/index.ts": 'export * from "@x/core";',
      },
    },
  ],
  [
    "has an alias that goes through its link",
    {
      files: {
        [APP]: 'import "~core/index";',
        "packages/app/tsconfig.json": {
          compilerOptions: {
            types: [],
            paths: { "~core/*": ["../../node_modules/@x/core/src/*"] },
          },
          include: ["src"],
        },
      },
    },
  ],
  [
    "includes files through its link, when they may declare globals",
    {
      files: {
        "packages/core/src/index.ts": "var shared = 1;",
        "packages/app/tsconfig.json": {
          compilerOptions: { types: [] },
          include: ["src", "../../node_modules/@x/core/src"],
        },
      },
    },
  ],
  [
    "loads one of its files as global types",
    {
      files: {
        "packages/app/tsconfig.json": {
          compilerOptions: { types: ["../core/src/globals.d.ts"] },
          include: ["src"],
        },
      },
    },
  ],
  [
    "has a link to one of its folders",
    { files: {}, links: { "packages/app/src/core": "../../core/src" } },
  ],
  [
    "imports from a folder that links to it",
    {
      files: { [APP]: 'import "../../../shared/core";' },
      links: { "shared/core": "../packages/core/src" },
    },
  ],
  [
    "imports it from a committed generated file",
    {
      files: {
        [APP]: 'import "./generated/client";',
        "packages/app/src/generated/client.ts": 'export * from "@x/core";',
      },
    },
  ],
  [
    "imports a package whose committed build output imports it",
    {
      files: {
        [APP]: 'import "@x/lib";',
        "packages/lib/dist/index.d.ts": 'export * from "@x/core";',
      },
    },
  ],
  [
    "imports it by a path through the package around it",
    { changed: PLUGIN, files: { [APP]: 'import "@x/lib/plugins/core";' } },
  ],
  [
    "imports it through a pattern in another package's exports",
    {
      changed: PLUGIN,
      files: {
        [APP]: 'import "@x/lib/core";',
        "packages/lib/package.json": {
          name: "@x/lib",
          exports: { "./*": "./plugins/*/src/index.ts" },
        },
      },
    },
  ],
  [
    "imports it through its own # name",
    {
      files: {
        [APP]: 'import "#core";',
        "packages/app/package.json": {
          name: "@x/app",
          imports: { "#core": "@x/core" },
        },
      },
    },
  ],
  [
    "imports an installed plugin that depends on it",
    {
      files: {
        [APP]: 'import "plugin";',
        "node_modules/plugin/package.json": {
          name: "plugin",
          dependencies: { helper: "1" },
        },
        "node_modules/helper/package.json": {
          name: "helper",
          peerDependencies: { "@x/core": "1" },
        },
      },
    },
  ],
])("checks a package that %s", async (_name, layout) => {
  expect(await isAppIndependent(layout)).toBe(false);
});

it.each<[string, Layout]>([
  ["imports nothing", { files: {} }],
  ["imports another package", { files: { [APP]: 'import "@x/lib";' } }],
  [
    "only shares path aliases with it",
    {
      files: {
        "packages/app/tsconfig.json": {
          extends: "../../tsconfig.base.json",
          include: ["src"],
        },
        "tsconfig.base.json": {
          compilerOptions: { paths: { "@x/*": ["./packages/*/src"] } },
        },
      },
    },
  ],
  [
    "includes only the files at the repository root",
    { files: { "packages/app/tsconfig.json": { include: ["../../*.d.ts"] } } },
  ],
  [
    "depends on it without importing it",
    {
      files: {
        "packages/app/package.json": {
          name: "@x/app",
          dependencies: { "@x/core": "*" },
        },
      },
    },
  ],
])("leaves out a package that %s", async (_name, layout) => {
  expect(await isAppIndependent(layout)).toBe(true);
});
