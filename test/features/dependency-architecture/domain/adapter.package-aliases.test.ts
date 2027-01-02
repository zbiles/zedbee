import { expect, it } from "vitest";
import { DEPENDENCY_RULE_NAMES } from "../../../../src/features/dependency-architecture/domain/rules.js";
import { edgeContext, stagedFindings } from "./adapter-fixture.js";

const { missingDependency, productionToDev, unresolved } =
  DEPENDENCY_RULE_NAMES;

const manifest = {
  dependencies: { react: "19.0.0", "@acme/icons": "1.0.0" },
  devDependencies: { vite: "8.0.0", "@acme/build-tools": "1.0.0" },
};

/** The rules broken by one import, in a project with these `paths`. */
async function brokenRules(
  specifier: string,
  paths: Readonly<Record<string, readonly string[]>>,
): Promise<readonly string[]> {
  const context = await edgeContext(
    `import * as used from "${specifier}"; export const changed = used;\n`,
    async (fixture) => {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { paths },
        include: ["src"],
      });
      await fixture.write("types/shims.d.ts", "export const shim: number;\n");
      await fixture.write("libs/ui/index.ts", "export const ui = 1;\n");
    },
    manifest,
  );
  return (await stagedFindings(context)).map(({ rule }) => rule);
}

it.each([
  ["react", []],
  ["react/jsx-runtime", []],
  ["shims", []],
  ["vite", [productionToDev]],
  ["left-pad", [missingDependency]],
])(
  "finds packages beside a catch-all path: %s",
  async (specifier, expected) => {
    expect(await brokenRules(specifier, { "*": ["./types/*"] })).toEqual(
      expected,
    );
  },
);

it.each([
  ["@acme/ui", []],
  ["@acme/icons", []],
  ["@acme/build-tools", [productionToDev]],
  ["@acme/gone", [unresolved]],
])(
  "finds installed packages that share a path's prefix: %s",
  async (specifier, expected) => {
    expect(
      await brokenRules(specifier, { "@acme/*": ["./libs/*/index.ts"] }),
    ).toEqual(expected);
  },
);

it.each(["vscode", "electron", "electron/main", "bun"])(
  "accepts a module that the running program supplies: %s",
  async (specifier) => {
    expect(await brokenRules(specifier, {})).toEqual([]);
  },
);

it.each(["#gone", "~/gone", "@/gone"])(
  "never takes a project's own shorthand for a package: %s",
  async (specifier) => {
    expect(await brokenRules(specifier, {})).toEqual([unresolved]);
  },
);

it("does not look for an installed package that a path renames", async () => {
  expect(await brokenRules("view", { view: ["./node_modules/react"] })).toEqual(
    [],
  );
});
