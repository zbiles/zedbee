import { expect, it } from "vitest";
import {
  configuredPaths,
  readProjectOptions,
} from "../../../../../src/core/checks/compiler/reach/project-options.js";

const options = (configs: Record<string, Record<string, unknown>>) =>
  readProjectOptions("packages/app", new Map(Object.entries(configs)));

it("covers the project's own folder when it lists no files", () => {
  const { folders } = options({ "packages/app/tsconfig.json": {} });
  expect([...folders]).toEqual(["packages/app"]);
});

it("does not cover the folder of a shared config it extends", () => {
  const { folders } = options({
    "packages/app/tsconfig.json": { include: ["src/**/*.ts"] },
    "tsconfig.base.json": { compilerOptions: { strict: true } },
  });
  expect([...folders]).toEqual(["packages/app/src"]);
});

it("follows includes, references and root folders out of the workspace", () => {
  const { folders } = options({
    "packages/app/tsconfig.json": {
      include: ["src", "../shared/*.d.ts"],
      references: [{ path: "../web/tsconfig.build.json" }, { path: "../api" }],
      compilerOptions: { rootDirs: ["../generated"] },
    },
  });
  expect([...folders].sort()).toEqual([
    "packages/api",
    "packages/app/src",
    "packages/generated",
    "packages/shared/*.d.ts",
    "packages/web",
  ]);
});

it("reads ${configDir} as the workspace, not the shared config's folder", () => {
  const { folders } = options({
    "config/tsconfig.json": { include: ["${configDir}/src"] },
  });
  expect([...folders]).toEqual(["packages/app/src"]);
});

it.each([
  ["@web/button", "packages/web/src/button"],
  ["exact", "packages/exact.ts"],
  ["icons/home.svg", "packages/icons/home.ts"],
  ["lib/util", "packages/lib/util"],
])("gives %s the path that the settings map it to", (specifier, path) => {
  const settings = options({
    "packages/app/tsconfig.json": {
      compilerOptions: {
        baseUrl: "..",
        paths: {
          "@web/*": ["web/src/*"],
          exact: ["exact.ts"],
          "icons/*.svg": ["icons/*.ts"],
        },
      },
    },
  });
  expect(configuredPaths(settings, specifier)).toContain(path);
});
