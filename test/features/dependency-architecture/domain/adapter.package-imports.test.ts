import { expect, it } from "vitest";
import { DEPENDENCY_RULE_NAMES } from "../../../../src/features/dependency-architecture/domain/rules.js";
import { edgeContext, stagedFindings } from "./adapter-fixture.js";

const { missingDependency, productionToDev, unresolved } =
  DEPENDENCY_RULE_NAMES;

const manifest = {
  devDependencies: {
    "type-fest": "4.0.0",
    "@types/estree": "1.0.0",
    "@types/scope__name": "1.0.0",
  },
};

async function brokenRules(source: string): Promise<readonly string[]> {
  const context = await edgeContext(source, () => Promise.resolve(), manifest);
  return (await stagedFindings(context)).map(({ rule }) => rule);
}

it.each([
  "import type { JsonValue } from 'type-fest'; export type A = JsonValue;",
  "import { type JsonValue } from 'type-fest'; export type A = JsonValue;",
  "export type { JsonValue } from 'type-fest';",
  "export type A = import('type-fest').JsonValue;",
  "import type { Node } from 'estree'; export type A = Node;",
  "import type { Node } from '@scope/name'; export type A = Node;",
])("accepts types from a development dependency: %s", async (source) => {
  expect(await brokenRules(source)).toEqual([]);
});

it.each([
  [
    "import { value } from 'type-fest'; export const a = value;",
    productionToDev,
  ],
  [
    "import type { JsonValue } from 'type-fest'; import { value } from 'type-fest'; export const a: JsonValue = value;",
    productionToDev,
  ],
  ["import 'type-fest'; export {};", productionToDev],
  [
    "import { value } from 'estree'; export const a = value;",
    missingDependency,
  ],
  [
    "import type { Node } from 'absent'; export type A = Node;",
    missingDependency,
  ],
])("still reports %s", async (source, rule) => {
  expect(await brokenRules(source)).toEqual([rule]);
});

it.each([
  ["fixture/helper", []],
  ["fixture/absent", [unresolved]],
])("lets a package import itself by name: %s", async (specifier, expected) => {
  const context = await edgeContext(
    `import { helper } from '${specifier}'; export const changed = helper;\n`,
    async (fixture) => {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        exports: { "./helper": "./src/helper.ts" },
      });
      await fixture.write("src/helper.ts", "export const helper = 1;\n");
    },
  );
  expect((await stagedFindings(context)).map(({ rule }) => rule)).toEqual(
    expected,
  );
});

it.each([
  ["fixture/icons/star", []],
  ["fixture/icons/sky/moon", []],
  ["fixture/icons/absent", [unresolved]],
  // A longer pattern wins, and this one is closed.
  ["fixture/icons/private/key", [unresolved]],
])("follows a wildcard export: %s", async (specifier, expected) => {
  const context = await edgeContext(
    `import { icon } from '${specifier}'; export const changed = icon;\n`,
    async (fixture) => {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        exports: {
          "./icons/*": "./dist/icons/*.js",
          "./icons/private/*": null,
        },
      });
      for (const name of ["star", "sky/moon", "private/key"])
        await fixture.write(`src/icons/${name}.ts`, "export const icon = 1;\n");
    },
  );
  expect((await stagedFindings(context)).map(({ rule }) => rule)).toEqual(
    expected,
  );
});
