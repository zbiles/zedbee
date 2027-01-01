import { expect, it } from "vitest";
import { isIndependentOfChanges } from "../../../../../src/core/checks/compiler/reach/independence.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { changeSetOf } from "../../../../helpers/change-set.js";
import { createInspectionFixtures } from "../../../project/fixture.js";

const CHANGED = "packages/web/src/value.ts";

/** Whether `packages/api` is skipped. One root config covers every package. */
async function skipsApi({
  before = "export const value = 1;",
  after = "export const value = 2;",
  others = {},
  config = { include: ["packages/*/src"] },
}: {
  before?: string;
  after?: string;
  others?: Record<string, string>;
  config?: object;
}): Promise<boolean> {
  const { baseline, staged, live } = await createInspectionFixtures();
  for (const fixture of [baseline, staged]) {
    await fixture.writeJson("package.json", { workspaces: ["packages/*"] });
    await fixture.writeJson("tsconfig.json", config);
    for (const name of ["api", "ui", "web"]) {
      await fixture.writeJson(`packages/${name}/package.json`, {
        name: `@org/${name}`,
      });
      await fixture.write(
        `packages/${name}/src/index.ts`,
        "export const name = 1;",
      );
    }
    for (const [path, text] of Object.entries(others))
      await fixture.write(path, text);
  }
  await baseline.write(CHANGED, before);
  await staged.write(CHANGED, after);
  const targetInspection = await inspectRepository(staged.root);
  return isIndependentOfChanges(
    {
      repositoryRoot: live.root,
      baselineInspection: await inspectRepository(baseline.root),
      targetInspection,
      signal: new AbortController().signal,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: changeSetOf([
        { path: CHANGED, status: "modified", addedRanges: [] },
      ]),
    },
    targetInspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === "packages/api",
    )!,
  );
}

it("skips a package that does not import the changed one", async () => {
  expect(await skipsApi({})).toBe(true);
  // As Vite projects have in every package.
  const types = '/// <reference types="vite/client" />';
  const others = {
    "packages/ui/src/env.d.ts": types,
    "packages/web/src/env.d.ts": types,
  };
  expect(await skipsApi({ others })).toBe(true);
});

it.each([
  ["by name", 'export { value } from "@org/web";'],
  ["by path", 'export { value } from "../../web/src/value";'],
])("checks a package that imports the changed one %s", async (_, source) => {
  const others = { "packages/api/src/index.ts": source };
  expect(await skipsApi({ others })).toBe(false);
});

it("checks a package that imports the changed one through another", async () => {
  const others = {
    "packages/api/src/index.ts": 'export * from "@org/ui";',
    "packages/ui/src/index.ts": 'export * from "@org/web";',
  };
  expect(await skipsApi({ others })).toBe(false);
});

it.each([
  ["starts to declare globals", "export {};\ndeclare global { var a: 1 }"],
  ["starts to extend a module", 'export {};\ndeclare module "x" {}'],
  ["starts to load types", '/// <reference types="x" />\nexport {};'],
  ["imports something else", 'import "x";\nexport const value = 1;'],
  ["stops being a module", "const value = 1;"],
])("checks every package when the change %s", async (_, text) => {
  expect(await skipsApi({ after: text })).toBe(false);
  expect(await skipsApi({ before: text })).toBe(false);
  expect(await skipsApi({ after: text, config: {} })).toBe(false);
});

it.each([
  [
    "an import",
    'declare global { var shared: typeof import("../../web/src/value").value }\nexport {};',
  ],
  ["a reference", '/// <reference types="../../web/src/value" />'],
])(
  "checks a package whose globals use the changed file by %s",
  async (_, text) => {
    const others = { "packages/ui/src/globals.ts": text };
    expect(await skipsApi({ others })).toBe(false);
  },
);
