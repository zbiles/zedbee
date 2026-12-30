import { describe, expect, it } from "vitest";
import { deadCodeAdapter } from "../../../../src/features/dead-code/domain/adapter.js";
import { knipName, context } from "./adapter-fixture.js";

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
});
