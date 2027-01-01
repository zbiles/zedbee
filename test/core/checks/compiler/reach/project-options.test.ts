import { expect, it } from "vitest";
import {
  configuredPaths,
  readProjectOptions,
} from "../../../../../src/core/checks/compiler/reach/project-options.js";

const options = (configs: Record<string, Record<string, unknown>>) =>
  readProjectOptions(
    {
      relativeRoot: "packages/app",
      tsconfigPaths: ["packages/app/tsconfig.json"],
    },
    new Map(Object.entries(configs)),
  );

it("covers the project's own folder when it lists no files", () => {
  const { included } = options({ "packages/app/tsconfig.json": {} });
  expect([...included]).toEqual(["packages/app"]);
});

it("does not cover the folder of a shared config it extends", () => {
  const { included } = options({
    "packages/app/tsconfig.json": { include: ["src/**/*.ts"] },
    "tsconfig.base.json": { compilerOptions: { strict: true } },
  });
  expect([...included]).toEqual(["packages/app/src"]);
});

it("covers the folder of a config it takes from above", () => {
  const { included } = readProjectOptions(
    { relativeRoot: "packages/app", tsconfigPaths: ["tsconfig.json"] },
    new Map([["tsconfig.json", {}]]),
  );
  expect([...included]).toEqual(["."]);
});

it("follows includes, references and root folders out of the workspace", () => {
  const { folders, included } = options({
    "packages/app/tsconfig.json": {
      include: ["src", "../shared/*.d.ts"],
      references: [{ path: "../web/tsconfig.build.json" }, { path: "../api" }],
      compilerOptions: { rootDirs: ["../generated"] },
    },
  });
  expect([...folders, ...included].sort()).toEqual([
    "packages/api",
    "packages/app/src",
    "packages/generated",
    "packages/shared/*.d.ts",
    "packages/web",
  ]);
});

it("reads ${configDir} as the workspace, not the shared config's folder", () => {
  const { included } = options({
    "config/tsconfig.json": { include: ["${configDir}/src"] },
  });
  expect([...included]).toEqual(["packages/app/src"]);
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
