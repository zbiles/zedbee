import { describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

/** An `app` package using `@org/lib`, which npm links to `packages/lib`. */
async function linkedWorkspaces(
  types: readonly string[] = [],
  appConfig = "packages/app/tsconfig.json",
) {
  const value = await fixtures();
  for (const fixture of [value.baseline, value.staged, value.live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      workspaces: ["packages/*"],
    });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.writeJson(appConfig, {
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        types,
      },
      include: ["**/src"],
    });
    await fixture.write("packages/app/src/main.ts", "export {};\n");
    await fixture.writeJson("packages/lib/package.json", {
      name: "@org/lib",
      exports: { ".": "./src/index.ts", "./globals": "./src/globals.d.ts" },
    });
    await fixture.write(
      "packages/lib/src/globals.d.ts",
      "declare function suite(name: string): void;\n",
    );
    await fixture.write(
      "packages/lib/src/index.ts",
      "export const width: number = 1;\n",
    );
  }
  await value.live.symlink("../../packages/lib", "node_modules/@org/lib");
  return value;
}

type Fixtures = Awaited<ReturnType<typeof linkedWorkspaces>>;

async function checkApp(value: Fixtures, ...changed: readonly string[]) {
  const { targetObservations } = await typescriptAdapter.collect({
    ...(await context(value, changes(...changed))),
    target: {
      id: "packages/app",
      kind: "workspace",
      relativeRoot: "packages/app",
    },
  });
  return targetObservations.map(({ rule }) => rule);
}

const MAIN = "packages/app/src/main.ts";
const LIBRARY = "packages/lib/src/index.ts";
const USES_WIDTH =
  'import { width } from "@org/lib";\nexport const w: number = width;\n';

describe("workspaces linked into node_modules", () => {
  it("checks code that imports another workspace by name", async () => {
    const value = await linkedWorkspaces();
    await value.staged.write(MAIN, USES_WIDTH);
    expect(await checkApp(value, MAIN)).toEqual([]);
  });

  it("reads the staged package, not the working copy", async () => {
    const value = await linkedWorkspaces();
    await value.staged.write(MAIN, USES_WIDTH);
    await value.staged.write(LIBRARY, 'export const width: string = "1";\n');
    expect(await checkApp(value, MAIN, LIBRARY)).toEqual(["typescript/TS2322"]);
  });

  it.each([
    ["leaves", {}],
    ["leaves, when installed types are checked too,", { skipLibCheck: false }],
  ])(
    "%s errors inside an imported workspace to that workspace",
    async (_, options) => {
      const value = await linkedWorkspaces();
      for (const fixture of [value.baseline, value.staged, value.live])
        await fixture.writeJson("packages/app/tsconfig.json", {
          compilerOptions: {
            strict: true,
            module: "ESNext",
            moduleResolution: "Bundler",
            types: [],
            ...options,
          },
          include: ["src"],
        });
      await value.staged.write(MAIN, USES_WIDTH);
      await value.staged.write(LIBRARY, 'export const width: number = "1";\n');
      expect(await checkApp(value, MAIN, LIBRARY)).toEqual([]);
      await value.staged.write(
        MAIN,
        `${USES_WIDTH}export const s: string = w;\n`,
      );
      expect(await checkApp(value, MAIN, LIBRARY)).toEqual([
        "typescript/TS2322",
      ]);
    },
  );

  it.each([
    ["one config for the whole repository", undefined],
    // Extending a config otherwise marks it as only a helper.
    ["a config that another workspace extends", "../../tsconfig.json"],
  ])("checks a workspace under %s", async (_, libraryExtends) => {
    const value = await linkedWorkspaces([], "tsconfig.json");
    for (const fixture of [value.baseline, value.staged, value.live]) {
      if (libraryExtends !== undefined)
        await fixture.writeJson("packages/lib/tsconfig.json", {
          extends: libraryExtends,
          include: ["src"],
        });
      await fixture.write(MAIN, USES_WIDTH);
    }
    await value.staged.write(LIBRARY, "export const width: number = 2;\n");
    expect(await checkApp(value, LIBRARY)).toEqual([]);
    await value.staged.write(LIBRARY, 'export const width = "2";\n');
    expect(await checkApp(value, LIBRARY)).toEqual(["typescript/TS2322"]);
  });

  it("says when no config covers a workspace", async () => {
    const value = await linkedWorkspaces([], "packages/lib/tsconfig.json");
    await value.staged.write(MAIN, USES_WIDTH);
    await expect(checkApp(value, MAIN)).rejects.toMatchObject({
      code: "TYPESCRIPT_CONFIG_TS5083",
      message: expect.stringContaining("There is no tsconfig.json") as string,
      path: "packages/app/tsconfig.json",
    });
  });

  it("prefers a package really installed closer to the code", async () => {
    const value = await linkedWorkspaces();
    await value.staged.write(MAIN, USES_WIDTH);
    const installed = "packages/app/node_modules/@org/lib";
    await value.live.writeJson(`${installed}/package.json`, {
      name: "@org/lib",
      types: "index.d.ts",
    });
    await value.live.write(
      `${installed}/index.d.ts`,
      "export declare const width: string;\n",
    );
    expect(await checkApp(value, MAIN)).toEqual(["typescript/TS2322"]);
  });

  it.each([
    ["the types list", ["@org/lib/globals"], ""],
    ["a reference comment", [], '/// <reference types="@org/lib/globals" />\n'],
  ])("loads a workspace's global types named by %s", async (_, types, line) => {
    const value = await linkedWorkspaces(types);
    await value.staged.write(
      MAIN,
      `${line}suite("a");\nsuite(1);\nexport {};\n`,
    );
    expect(await checkApp(value, MAIN)).toEqual(["typescript/TS2345"]);
  });

  it.each(["node_modules/@types/plain", "packages/types-plain"])(
    "uses separate types in %s for a JavaScript workspace",
    async (folder) => {
      const value = await linkedWorkspaces();
      for (const fixture of [value.baseline, value.staged, value.live]) {
        await fixture.writeJson("packages/plain/package.json", {
          name: "plain",
          main: "index.js",
        });
        await fixture.write("packages/plain/index.js", "exports.size = 1;\n");
        if (folder.startsWith("node_modules") && fixture !== value.live)
          continue;
        await fixture.writeJson(`${folder}/package.json`, {
          name: "@types/plain",
          types: "index.d.ts",
        });
        await fixture.write(
          `${folder}/index.d.ts`,
          "export declare const size: number;\n",
        );
      }
      await value.live.symlink("../packages/plain", "node_modules/plain");
      if (!folder.startsWith("node_modules"))
        await value.live.symlink(
          "../../packages/types-plain",
          "node_modules/@types/plain",
        );
      await value.staged.write(
        MAIN,
        'import { size } from "plain";\nexport const s: string = size;\n',
      );
      expect(await checkApp(value, MAIN)).toEqual(["typescript/TS2322"]);
    },
  );

  it("finds files whose names a package could not have", async () => {
    const value = await linkedWorkspaces();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("packages/lib/package.json", {
        name: "@org/lib",
        exports: { "./*": "./src/*.ts" },
      });
      await fixture.write(
        "packages/lib/src/routes/$id.ts",
        "export const route: number = 1;\n",
      );
    }
    await value.staged.write(
      MAIN,
      'import { route } from "@org/lib/routes/$id";\nexport const r: string = route;\n',
    );
    expect(await checkApp(value, MAIN)).toEqual(["typescript/TS2322"]);
  });

  it.each([
    ["a mistyped file", "@org/lib/nope", ["typescript/TS2307"]],
    ["a stylesheet", "@org/lib/theme.css", []],
  ])("reports %s as TypeScript does", async (_, specifier, expected) => {
    const value = await linkedWorkspaces();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("packages/app/package.json", {
        name: "app",
        dependencies: { "@org/lib": "*" },
      });
      await fixture.writeJson("packages/lib/package.json", {
        name: "@org/lib",
        exports: {
          "./theme.css": "./src/theme.css",
          "./*": "./src/*.ts",
        },
      });
      await fixture.write("packages/lib/src/theme.css", "body {}\n");
      await fixture.write(
        "packages/app/src/css.d.ts",
        'declare module "*.css";\n',
      );
    }
    await value.staged.write(MAIN, `export * from "${specifier}";\n`);
    expect(await checkApp(value, MAIN)).toEqual(expected);
  });

  it("stays incomplete when the package's types are not committed", async () => {
    const value = await linkedWorkspaces();
    await value.staged.write(MAIN, USES_WIDTH);
    for (const fixture of [value.staged, value.live])
      await fixture.writeJson("packages/lib/package.json", {
        name: "@org/lib",
        types: "dist/index.d.ts",
      });
    await value.live.write(
      "packages/lib/dist/index.d.ts",
      "export declare const width: number;\n",
    );
    await expect(checkApp(value, MAIN)).rejects.toMatchObject({
      code: "COMPARISON_INPUTS_UNVERIFIED",
      message:
        "Package '@org/lib' could not be read. It is linked to 'packages/lib', and the checked version of that folder does not have the files its imports need.",
    });
  });
});
