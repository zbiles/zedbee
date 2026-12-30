import { describe, expect, it } from "vitest";
import { inspectManagedCheck } from "../../../../src/core/checks/applicability/inspect-check.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { fixtureContext } from "./compiler-context-fixture.js";

describe("compiler input scheduling", () => {
  it.each([
    "script.py",
    "api/pyproject.toml",
    "types.pyi",
    "README.md",
    "guide.markdown",
    "guide.rst",
    "notes.txt",
    ".gitignore",
    "README.MD",
  ])("skips compiler checks for ordinary %s", async (path) => {
    const context = await fixtureContext(path);
    for (const check of ["types", "lint"] as const)
      expect(await inspectManagedCheck(check, context)).toMatchObject({
        applies: false,
      });
  });

  it.each([
    "sibling/index.ts",
    "sibling/index.JS",
    "types.d.ts",
    "values.json",
    "values.JSONC",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "input.custom",
    "api/other.toml",
    "docs/other.yaml",
  ])("keeps conservative compiler coverage for %s", async (path) => {
    const context = await fixtureContext(path);
    for (const check of ["types", "lint"] as const)
      expect(await inspectManagedCheck(check, context)).toMatchObject({
        applies: true,
      });
  });

  it.each([
    ["removed.md", "src/old.ts"],
    ["docs/openapi.yaml", "src/old.ts"],
    ["api/pyproject.toml", "src/old.ts"],
    ["src/new.ts", "old.md"],
  ])("checks both rename names: %s from %s", async (path, previousPath) => {
    const context = await fixtureContext(path!, previousPath);
    expect(await inspectManagedCheck("types", context)).toMatchObject({
      applies: true,
    });
  });

  it("retains forced compiler comparisons for unrelated edits", async () => {
    const context = await fixtureContext("script.py");
    context.config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { types: { when: "always" }, lint: { when: "always" } },
    });
    for (const check of ["types", "lint"] as const)
      expect(await inspectManagedCheck(check, context)).toMatchObject({
        applies: true,
      });
  });
});

it("skips provably closed sibling compiler projects but keeps importing projects", async () => {
  const f = await createInspectionFixture();
  await f.writeJson("package.json", {
    name: "root",
    workspaces: ["web", "isolated", "importing"],
  });
  for (const name of ["web", "isolated", "importing"]) {
    await f.writeJson(`${name}/package.json`, { name, private: true });
    await f.writeJson(`${name}/tsconfig.json`, {
      compilerOptions: { strict: true, types: [] },
      include: ["src"],
    });
    await f.write(
      `${name}/src/value.ts`,
      name === "importing"
        ? 'import {value} from "../../web/src/value"; export {value};'
        : "export const value = 1;",
    );
  }
  const inspection = await inspectRepository(f.root);
  const context = {
    ...(await fixtureContext("web/src/value.ts")),
    baselineInspection: inspection,
    targetInspection: inspection,
  };
  for (const check of ["lint", "types"] as const) {
    const result = await inspectManagedCheck(check, context);
    if (!result.applies) throw new Error("Expected compiler targets");
    expect(result.targets?.map((t) => t.relativeRoot)).toContain("web");
    if (check === "types")
      expect(result.targets?.map((t) => t.relativeRoot)).toContain("importing");
    else
      expect(result.targets?.map((t) => t.relativeRoot)).not.toContain(
        "importing",
      );
    expect(result.targets?.map((t) => t.relativeRoot)).not.toContain(
      "isolated",
    );
  }
});

it.each([
  'import "../../web/src/value"; export const value=1;',
  'export const value=()=>require("../../web/src/value");',
  "declare global { const shared: number } export {};",
  "const shared = 1;",
  '/// <reference path="../../web/src/value.ts" />\nexport {};',
])("retains unknown sibling coverage for %s", async (source) => {
  const f = await createInspectionFixture();
  await f.writeJson("package.json", {
    name: "root",
    workspaces: ["web", "sibling"],
  });
  for (const name of ["web", "sibling"]) {
    await f.writeJson(`${name}/package.json`, { name });
    await f.writeJson(`${name}/tsconfig.json`, {
      compilerOptions: { types: [] },
      include: ["src"],
    });
    await f.write(
      `${name}/src/value.ts`,
      name === "sibling" ? source : "export const value=1;",
    );
  }
  const inspection = await inspectRepository(f.root);
  const context = {
    ...(await fixtureContext("web/src/value.ts")),
    baselineInspection: inspection,
    targetInspection: inspection,
  };
  const result = await inspectManagedCheck("types", context);
  if (!result.applies) throw new Error("Expected compiler targets");
  expect(result.targets.map((t) => t.relativeRoot)).toContain("sibling");
});

it.each(["web/types.d.ts", "package-lock.json", "web/tsconfig.json"])(
  "retains compiler coverage for shared or unknown input %s",
  async (path) => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { workspaces: ["sibling"] });
    await f.writeJson("sibling/package.json", { name: "sibling" });
    await f.writeJson("sibling/tsconfig.json", {
      compilerOptions: { types: [] },
      include: ["src"],
    });
    await f.write("sibling/src/value.ts", "export const value=1;");
    const inspection = await inspectRepository(f.root);
    const context = {
      ...(await fixtureContext(path)),
      baselineInspection: inspection,
      targetInspection: inspection,
    };
    const result = await inspectManagedCheck("types", context);
    if (!result.applies) throw new Error("Expected compiler targets");
    expect(result.targets.map((t) => t.relativeRoot)).toContain("sibling");
  },
);

it.each(
  [
    [],
    ["README.md"],
    ["api/value.py"],
    ["api/value.py", "README.md"],
    ["README.md", "web/src/value.ts"],
  ].map((extra) => ({ extra })),
)(
  "keeps independent compiler selection for mixed changes $extra",
  async ({ extra }) => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { workspaces: ["web", "sibling"] });
    for (const name of ["web", "sibling"]) {
      await f.writeJson(`${name}/package.json`, { name });
      await f.writeJson(`${name}/tsconfig.json`, {
        compilerOptions: { types: [] },
        include: ["src"],
      });
      await f.write(`${name}/src/value.ts`, "export const value=1;");
    }
    const inspection = await inspectRepository(f.root);
    const context = {
      ...(await fixtureContext("web/src/value.ts")),
      baselineInspection: inspection,
      targetInspection: inspection,
    };
    const paths = [...extra, "web/src/value.ts"];
    context.changeSet = {
      ...context.changeSet,
      files: new Map(
        paths.map((path) => [
          path,
          { path, status: "modified" as const, addedRanges: [] },
        ]),
      ),
    };
    for (const check of ["types", "lint"] as const) {
      const result = await inspectManagedCheck(check, context);
      if (!result.applies) throw Error("Missing web analysis");
      expect(result.targets.map((t) => t.relativeRoot)).toEqual(["web"]);
    }
  },
);

it.each([
  "compiler.md",
  "compiler.py",
  "package-lock.json",
  "web/types.d.ts",
  "values.json",
  "unknown.file",
])(
  "does not narrow when a later mixed input is relevant: %s",
  async (extra) => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { workspaces: ["web", "sibling"] });
    for (const name of ["web", "sibling"]) {
      await f.writeJson(`${name}/package.json`, { name });
      await f.writeJson(`${name}/tsconfig.json`, {
        extends: "../compiler.md",
        compilerOptions: { types: [] },
        include: ["src"],
      });
      await f.write(`${name}/src/value.ts`, "export const value=1;");
    }
    await f.writeJson("compiler.md", { extends: "./compiler.py" });
    await f.writeJson("compiler.py", {});
    const inspection = await inspectRepository(f.root);
    const context = {
      ...(await fixtureContext("web/src/value.ts")),
      baselineInspection: inspection,
      targetInspection: inspection,
    };
    context.changeSet = {
      ...context.changeSet,
      files: new Map(
        ["web/src/value.ts", extra].map((path) => [
          path,
          { path, status: "modified" as const, addedRanges: [] },
        ]),
      ),
    };
    const result = await inspectManagedCheck("types", context);
    if (!result.applies) throw Error("Missing analysis");
    expect(result.targets.map((t) => t.relativeRoot)).toContain("sibling");
  },
);

it("shares complete change classification only for identical captured inputs", async () => {
  const { classifyCompilerChanges } =
    await import("../../../../src/core/checks/compiler/change-inputs.js");
  const context = await fixtureContext("README.md");
  const first = classifyCompilerChanges(context);
  expect(classifyCompilerChanges({ ...context })).toBe(first);
  expect(await first).toMatchObject({
    complete: true,
    requiresBroadComparison: false,
  });
  const renamed = await fixtureContext("README.md", "types.d.ts");
  expect(
    await classifyCompilerChanges({ ...context, changeSet: renamed.changeSet }),
  ).toMatchObject({ requiresBroadComparison: true });
});

it("recognizes an explicitly selected Swarm policy even with an ordinary documentation extension", async () => {
  const context = await fixtureContext("policy.md");
  context.config = resolveConfig(
    { schemaVersion: 2 },
    context.repositoryRoot + "/policy.md",
  );
  const { classifyCompilerChanges } =
    await import("../../../../src/core/checks/compiler/change-inputs.js");
  expect(await classifyCompilerChanges(context)).toMatchObject({
    complete: true,
    requiresBroadComparison: true,
  });
  expect(await inspectManagedCheck("types", context)).toMatchObject({
    applies: true,
  });
});
