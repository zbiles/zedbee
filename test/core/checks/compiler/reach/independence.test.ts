import { expect, it } from "vitest";
import { isIndependentOfChanges } from "../../../../../src/core/checks/compiler/reach/independence.js";
import {
  assertInstalledPackagesUnchanged,
  forgetInstalledPackages,
} from "../../../../../src/core/checks/compiler/reach/installed-packages.js";
import { inspectManagedCheck } from "../../../../../src/core/checks/applicability/inspect-check.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../../project/fixture.js";
import type { InspectionContext } from "../../../../../src/core/checks/contract/adapter.js";

async function fixture(source = 'export {value} from "@/local";') {
  const f = await createInspectionFixture();
  await f.writeJson("package.json", { workspaces: ["web", "extension"] });
  for (const name of ["web", "extension"]) {
    await f.writeJson(`${name}/package.json`, { name });
    await f.writeJson(`${name}/tsconfig.json`, {
      compilerOptions: {
        types: [],
        module: "ESNext",
        moduleResolution: "Bundler",
        jsx: "preserve",
        baseUrl: ".",
        paths: { "@/*": ["src/*"] },
      },
      include: ["src"],
      references: [{ path: "./tsconfig.tools.json" }],
    });
    await f.writeJson(`${name}/tsconfig.tools.json`, {
      compilerOptions: { types: [] },
      include: ["tools"],
    });
    await f.write(`${name}/src/local.ts`, "export const value=1;");
    await f.write(
      `${name}/src/popup.tsx`,
      name === "extension" ? source : "export const Popup=()=> <div/>;",
    );
    await f.write(`${name}/tools/build.ts`, "export const build=1;");
  }
  const inspection = await inspectRepository(f.root);
  const signal = new AbortController().signal;
  const context: InspectionContext = {
    repositoryRoot: f.root,
    baselineInspection: inspection,
    targetInspection: inspection,
    signal,
    config: resolveConfig({ schemaVersion: 2 }),
    changeSet: {
      isEmpty: false,
      files: new Map(
        ["web/src/popup.tsx", "README.md", "api/app.py"].map((path) => [
          path,
          { path, status: "modified" as const, addedRanges: [] },
        ]),
      ),
      containsAddedLine: () => false,
    },
  };
  return {
    f,
    context,
    workspace: inspection.workspaces.find(
      (w) => w.relativeRoot === "extension",
    )!,
  };
}

it("proves unchanged local aliases/imports/references independent and actually omits lint/type targets", async () => {
  const { context, workspace } = await fixture();
  expect(await isIndependentOfChanges(context, workspace)).toBe(true);
  for (const check of ["lint", "types"] as const) {
    const result = await inspectManagedCheck(check, context);
    if (!result.applies) throw Error("Web was skipped");
    expect(result.targets.map((t) => t.relativeRoot)).toEqual(["web"]);
  }
  assertInstalledPackagesUnchanged(context);
  forgetInstalledPackages(context);
});

it.each([
  'import "../../web/src/local"; export {};',
  'export {value} from "../../web/src/local";',
  'export type Value=import("../../web/src/local").Value;',
  'export const f=()=>import("../../web/src/local");',
  'export const f=()=>require("../../web/src/local");',
  '/// <reference path="../../web/src/local.ts" />\nexport {};',
  '/** @type {import("../../web/src/local").Value} */\nexport const value=1;',
  "export const f=()=>import(`../../web/src/local`);",
])("keeps a workspace that refers to the changed one: %s", async (source) => {
  const { context, workspace } = await fixture(source);
  expect(await isIndependentOfChanges(context, workspace)).toBe(false);
  const result = await inspectManagedCheck("types", context);
  if (!result.applies) throw Error("Missing analysis");
  expect(result.targets.map((t) => t.relativeRoot)).toContain("extension");
});

it("keeps a workspace whose installed package is a link to the changed one", async () => {
  const { f, context, workspace } = await fixture(
    'export {value} from "fixture-package";',
  );
  const { mkdir, symlink } = await import("node:fs/promises");
  await mkdir(`${f.root}/extension/node_modules`, { recursive: true });
  await symlink(
    "../../web",
    `${f.root}/extension/node_modules/fixture-package`,
  );
  expect(await isIndependentOfChanges(context, workspace)).toBe(false);
});

it("leaves out an unaffected workspace even when its packages are not installed", async () => {
  const { f, context } = await fixture("export const local=1;");
  await f.writeJson("extension/package.json", {
    name: "extension",
    devDependencies: { "@types/node": "1.0.0" },
  });
  const inspection = await inspectRepository(f.root);
  expect(
    await isIndependentOfChanges(
      {
        ...context,
        baselineInspection: inspection,
        targetInspection: inspection,
      },
      inspection.workspaces.find((w) => w.relativeRoot === "extension")!,
    ),
  ).toBe(true);
});

it("rejects changed source/declarations/renames, forced and merge comparisons", async () => {
  const { context, workspace } = await fixture();
  for (const next of [
    { ...context, mergeComparison: true },
    {
      ...context,
      config: resolveConfig({
        schemaVersion: 2,
        checks: { types: { when: "always" } },
      }),
    },
    {
      ...context,
      changeSet: {
        ...context.changeSet,
        files: new Map([
          [
            "README.md",
            {
              path: "README.md",
              previousPath: "extension/src/local.ts",
              status: "renamed" as const,
              addedRanges: [],
            },
          ],
        ]),
      },
    },
    {
      ...context,
      changeSet: {
        ...context.changeSet,
        files: new Map([
          [
            "web/types.d.ts",
            {
              path: "web/types.d.ts",
              status: "deleted" as const,
              addedRanges: [],
            },
          ],
        ]),
      },
    },
  ])
    expect(await isIndependentOfChanges(next, workspace)).toBe(false);
});

it("checks cancellation while waiting for bounded proof acquisition", async () => {
  const { context, workspace } = await fixture();
  const controller = new AbortController();
  controller.abort();
  await expect(
    isIndependentOfChanges(
      { ...context, signal: controller.signal },
      workspace,
    ),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("actual index scans skip independent targets, preserve new errors and match broad results", async () => {
  const { createGitRepository } =
    await import("../../../../helpers/git-repository.js");
  const { runScan } =
    await import("../../../../../src/features/scan/domain/run-scan.js");
  const repo = await createGitRepository();
  const checks = {
    lint: "error",
    types: "error",
    formatting: "off",
    secrets: "off",
    cyclomaticComplexity: "off",
    readabilityComplexity: "off",
    structuralSecurity: "off",
    duplication: "off",
    dependencyArchitecture: "off",
    deadCode: "off",
    reactCorrectness: "off",
    reactAccessibility: "off",
    vulnerabilities: "off",
  };
  await repo.write(
    "package.json",
    JSON.stringify({ name: "root", workspaces: ["web", "extension"] }),
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({ schemaVersion: 2, checks }),
  );
  for (const name of ["web", "extension"]) {
    await repo.write(`${name}/package.json`, JSON.stringify({ name }));
    await repo.write(
      `${name}/tsconfig.json`,
      JSON.stringify({
        compilerOptions: {
          types: [],
          module: "ESNext",
          moduleResolution: "Bundler",
          noEmit: true,
        },
        include: ["src"],
      }),
    );
    await repo.write(`${name}/src/local.ts`, "export const value=1;");
    await repo.write(`${name}/src/index.ts`, 'export {value} from "./local";');
  }
  await repo.commitAll("baseline");
  await repo.write("web/src/local.ts", "export const value:string=1;");
  await repo.write("README.md", "unrelated documentation");
  await repo.git(["add", "web/src/local.ts", "README.md"]);
  // Unstaged repair must not hide the staged type error.
  await repo.write("web/src/local.ts", 'export const value:string="ok";');
  const selected = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(selected.outcome).toBe("blocked");
  expect(
    selected.checks.filter(
      (c) =>
        ["lint", "types"].includes(c.checkId) &&
        c.target === "extension" &&
        c.status !== "skipped",
    ),
  ).toHaveLength(0);
  expect(
    selected.summary.findings.some((f) => f.rule === "typescript/TS2322"),
  ).toBe(true);
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      checks: {
        ...checks,
        lint: { severity: "error", when: "always" },
        types: { severity: "error", when: "always" },
      },
    }),
  );
  await repo.git(["add", ".zedbeerc.jsonc"]);
  const broad = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(
    broad.checks.some((c) => c.target === "extension" && c.checkId === "types"),
  ).toBe(true);
  const canonical = (report: typeof broad) =>
    report.summary.findings.map(
      ({ check, rule, severity, message, location, attribution }) => ({
        check,
        rule,
        severity,
        message,
        location,
        attribution,
      }),
    );
  expect(canonical(selected)).toEqual(canonical(broad));
  expect(broad.outcome).toBe(selected.outcome);
});

it("does not omit a module augmentation edge", async () => {
  const { context, workspace } = await fixture(
    'declare module "../../web/src/local" { export const extra: number; } export {};',
  );
  expect(await isIndependentOfChanges(context, workspace)).toBe(false);
});

it("notices packages installed while the checks run, for each scan separately", async () => {
  const first = await fixture();
  const second = await fixture();
  for (const { context, workspace } of [first, second])
    expect(await isIndependentOfChanges(context, workspace)).toBe(true);
  forgetInstalledPackages(first.context);
  for (const { f } of [first, second])
    await f.writeJson("node_modules/late/package.json", { name: "late" });
  expect(() => assertInstalledPackagesUnchanged(first.context)).not.toThrow();
  expect(() => assertInstalledPackagesUnchanged(second.context)).toThrowError(
    expect.objectContaining({ code: "COMPARISON_INPUTS_CHANGED" }),
  );
});

it("retains cross-workspace project references even when no direct import names the changed source", async () => {
  const { f, context, workspace } = await fixture();
  await f.writeJson("extension/tsconfig.json", {
    compilerOptions: {
      types: [],
      module: "ESNext",
      moduleResolution: "Bundler",
    },
    include: ["src"],
    references: [{ path: "../web/tsconfig.json" }],
  });
  expect(await isIndependentOfChanges(context, workspace)).toBe(false);
});

it("keeps per-file JSX runtime pragmas outside the optimization proof", async () => {
  const { f, context, workspace } = await fixture(
    "/** @jsxImportSource custom */\nexport const Popup=()=> <div/>;",
  );
  await f.writeJson("extension/tsconfig.json", {
    compilerOptions: {
      types: [],
      jsx: "react-jsx",
      module: "ESNext",
      moduleResolution: "Bundler",
      baseUrl: ".",
      paths: { "custom/jsx-runtime": ["../web/src/local.ts"] },
    },
    include: ["src"],
  });
  await f.writeJson("extension/node_modules/react/package.json", {
    name: "react",
    types: "index.d.ts",
  });
  await f.write(
    "extension/node_modules/react/jsx-runtime.d.ts",
    "export declare const jsx: unknown;",
  );
  expect(await isIndependentOfChanges(context, workspace)).toBe(false);
});

it.each([
  {
    path: "web/src/value.ts",
    extension: 'export { value } from "cross/missing";',
  },
  {
    path: "web/src/globals.d.ts",
    extension: "export const value = 1;",
  },
])(
  "retains separate merge compiler coverage for $path and unresolved aliases",
  async ({ path, extension }) => {
    const f = await createInspectionFixture();
    for (const name of ["web", "extension"]) {
      const manifest = { name, dependencies: { cross: "1.0.0" } };
      await f.writeJson(`${name}/package.json`, manifest);
      await f.writeJson(`${name}/package-lock.json`, {
        name,
        lockfileVersion: 3,
        packages: { "": manifest, "node_modules/cross": { version: "1.0.0" } },
      });
      await f.writeJson(`${name}/tsconfig.json`, {
        compilerOptions: {
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          paths: { "cross/*": ["../web/src/*"] },
        },
        include: ["src"],
      });
      await f.write(
        `${name}/src/value.ts`,
        name === "extension" ? extension : "export const value = 1;",
      );
    }
    const inspection = await inspectRepository(f.root);
    const context: InspectionContext = {
      repositoryRoot: f.root,
      baselineInspection: inspection,
      targetInspection: inspection,
      mergeComparison: true,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: {
        isEmpty: false,
        files: new Map([[path, { path, status: "modified", addedRanges: [] }]]),
        containsAddedLine: () => false,
      },
    };
    const workspace = inspection.workspaces.find(
      (w) => w.relativeRoot === "extension",
    )!;
    expect(await isIndependentOfChanges(context, workspace)).toBe(false);
  },
);

it.each(["script.sh", "style.css", "icon.svg", "settings.ini"])(
  "proves separate workspaces independent of modified %s",
  async (name) => {
    const f = await createInspectionFixture();
    for (const root of ["web", "extension", "third"]) {
      const manifest = { name: root };
      await f.writeJson(`${root}/package.json`, manifest);
      await f.writeJson(`${root}/package-lock.json`, {
        name: root,
        lockfileVersion: 3,
        packages: { "": manifest },
      });
      await f.writeJson(`${root}/tsconfig.json`, {
        compilerOptions: { types: [] },
        include: ["src"],
      });
      await f.write(`${root}/src/main.ts`, "export const value = 1;");
    }
    const path = `web/${name}`;
    await f.write(path, "before");
    const inspection = await inspectRepository(f.root);
    const context: InspectionContext = {
      repositoryRoot: f.root,
      baselineInspection: inspection,
      targetInspection: inspection,
      baseComparison: true,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: {
        isEmpty: false,
        files: new Map([
          [path, { path, status: "modified", addedRanges: [] }],
          [
            "web/src/main.ts",
            { path: "web/src/main.ts", status: "modified", addedRanges: [] },
          ],
        ]),
        containsAddedLine: () => false,
      },
    };
    const workspace = inspection.workspaces.find(
      (w) => w.relativeRoot === "extension",
    )!;
    expect(await isIndependentOfChanges(context, workspace)).toBe(true);
    const staged = {
      ...context,
      baseComparison: false,
      changeSet: {
        ...context.changeSet,
        files: new Map([
          [path, { path, status: "modified" as const, addedRanges: [] }],
        ]),
      },
    };
    expect(await isIndependentOfChanges(staged, workspace)).toBe(true);
  },
);

it.each(["relative", "alias", "baseUrl", "json"])(
  "retains a workspace importing changed assets through %s",
  async (kind) => {
    const f = await createInspectionFixture();
    const specifiers: Record<string, string> = {
      relative: "../../web/style.css",
      alias: "@web/style.css",
      baseUrl: "web/style.css",
      json: "../../web/style.json",
    };
    for (const root of ["web", "extension"]) {
      const manifest = { name: root };
      await f.writeJson(`${root}/package.json`, manifest);
      await f.writeJson(`${root}/package-lock.json`, {
        name: root,
        lockfileVersion: 3,
        packages: { "": manifest },
      });
      await f.writeJson(`${root}/tsconfig.json`, {
        compilerOptions: {
          types: [],
          moduleResolution: "Bundler",
          module: "ESNext",
          baseUrl: "..",
          paths: { "@web/*": ["web/*"] },
        },
        include: ["src"],
      });
      await f.write(
        `${root}/src/main.ts`,
        root === "extension" ? `import "${specifiers[kind]}";` : "export {};",
      );
      await f.write(`${root}/src/assets.d.ts`, 'declare module "*.css";');
    }
    const path = kind === "json" ? "web/style.json" : "web/style.css";
    await f.write(path, kind === "json" ? "{}" : "body {} ");
    const inspection = await inspectRepository(f.root);
    const context: InspectionContext = {
      repositoryRoot: f.root,
      baselineInspection: inspection,
      targetInspection: inspection,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: {
        isEmpty: false,
        files: new Map([[path, { path, status: "modified", addedRanges: [] }]]),
        containsAddedLine: () => false,
      },
    };
    const workspace = inspection.workspaces.find(
      (w) => w.relativeRoot === "extension",
    )!;
    expect(await isIndependentOfChanges(context, workspace)).toBe(false);
  },
);
