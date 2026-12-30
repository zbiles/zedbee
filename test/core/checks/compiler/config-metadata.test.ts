import { describe, expect, it } from "vitest";
import { inspectManagedCheck } from "../../../../src/core/checks/applicability/inspect-check.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import { fixtureContext } from "./compiler-context-fixture.js";

describe("compiler configuration metadata boundaries", () => {
  it.each([
    "config/compiler.md",
    "config/compiler.py",
    "config/compiler.txt",
    "api/pyproject.toml",
  ])("does not classify inherited %s as unrelated", async (path) => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "synthetic" });
    await fixture.write("src/index.ts", "export const value = 1;\n");
    await fixture.writeJson("tsconfig.json", { extends: `./${path}` });
    await fixture.writeJson(path, {});
    const inspection = await inspectRepository(fixture.root);
    const context = {
      ...(await fixtureContext(path)),
      baselineInspection: inspection,
      targetInspection: inspection,
    };
    expect(await inspectManagedCheck("types", context)).toMatchObject({
      applies: true,
    });
  });

  it.each([
    "{ broken",
    JSON.stringify({ extends: "./missing.md" }),
    JSON.stringify({ extends: "external-config-package" }),
    JSON.stringify({ extends: 42 }),
    JSON.stringify({ references: [{ path: 42 }] }),
    JSON.stringify({ references: "invalid" }),
    JSON.stringify({ extends: "../../outside.md" }),
  ])("retains unknown coverage for incomplete metadata %s", async (config) => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "synthetic" });
    await fixture.write("src/index.ts", "export const value = 1;\n");
    await fixture.write("tsconfig.json", config);
    const inspection = await inspectRepository(fixture.root);
    const context = {
      ...(await fixtureContext("script.py")),
      baselineInspection: inspection,
      targetInspection: inspection,
    };
    expect(await inspectManagedCheck("types", context)).toMatchObject({
      applies: true,
    });
  });

  it("checks baseline-only inherited config dependencies and records missing candidates", async () => {
    const baseline = await createInspectionFixture();
    const target = await createInspectionFixture();
    for (const fixture of [baseline, target]) {
      await fixture.writeJson("package.json", { name: "synthetic" });
      await fixture.write("src/index.ts", "export const value = 1;\n");
    }
    await baseline.writeJson("tsconfig.json", { extends: "./compiler.md" });
    await baseline.writeJson("compiler.md", {});
    await target.writeJson("tsconfig.json", {});
    const context = {
      ...(await fixtureContext("compiler.md")),
      baselineInspection: await inspectRepository(baseline.root),
      targetInspection: await inspectRepository(target.root),
    };
    expect(await inspectManagedCheck("types", context)).toMatchObject({
      applies: true,
    });
  });
});

// Relevance must remain conservative when metadata discovery cannot establish
// the selected input closure, without following escaped paths.
describe("compiler metadata completeness", () => {
  it("records missing contained config candidates and keeps path-only compatibility", async () => {
    const {
      createCompilerConfigurationInputResolver,
      createCompilerConfigurationResolver,
    } =
      await import("../../../../src/core/checks/compiler/config/configuration-paths.js");
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "synthetic" });
    await fixture.writeJson("tsconfig.json", {
      extends: "./missing.md",
      references: [{ path: "./directory" }],
    });
    await fixture.writeJson("directory/tsconfig.json", {});
    const inspection = await inspectRepository(fixture.root);
    const workspace = inspection.workspaces[0]!;
    const inputs = await createCompilerConfigurationInputResolver(
      inspection.snapshotRoot,
    )(workspace);
    expect(inputs.complete).toBe(false);
    expect(inputs.paths.has("missing.md/tsconfig.json")).toBe(false);
    expect([...inputs.paths]).toEqual(
      expect.arrayContaining([
        "tsconfig.json",
        "missing.md",
        "missing.md.json",
        "directory/tsconfig.json",
      ]),
    );
    expect([
      ...(await createCompilerConfigurationResolver(inspection.snapshotRoot)(
        workspace,
      )),
    ]).toEqual(
      expect.arrayContaining(["tsconfig.json", "directory/tsconfig.json"]),
    );
    expect(
      (
        await createCompilerConfigurationResolver(inspection.snapshotRoot)(
          workspace,
        )
      ).has("missing.md"),
    ).toBe(false);
  });

  it("shares a decision across stable selected inspections and changed-path identities", async () => {
    const { compilerInputRelevance } =
      await import("../../../../src/core/checks/compiler/inputs.js");
    const context = await fixtureContext("script.py");
    const workspace = context.targetInspection.workspaces[0]!;
    const first = compilerInputRelevance(context, workspace);
    expect(compilerInputRelevance({ ...context }, workspace)).toBe(first);
    expect(await first).toEqual({ relevant: false, reason: "unrelated" });
    const changedContext = await fixtureContext("unknown.asset");
    expect(
      await compilerInputRelevance(
        { ...context, changeSet: changedContext.changeSet },
        workspace,
      ),
    ).toEqual({ relevant: true, reason: "unknown" });
  });

  it("allows project formatters to decide support for a custom changed format", async () => {
    const context = await fixtureContext("value.fixturetxt");
    context.config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { engine: "project" } },
    });
    expect(await inspectManagedCheck("formatting", context)).toMatchObject({
      applies: true,
    });
  });
});

it("bounds metadata discovery before reading oversized compiler configs", async () => {
  const { createCompilerConfigurationInputResolver } =
    await import("../../../../src/core/checks/compiler/config/configuration-paths.js");
  const f = await createInspectionFixture();
  await f.writeJson("package.json", { name: "metadata-budget" });
  await f.write("src/value.ts", "export const value=1;");
  await f.write("tsconfig.json", " ".repeat(64 * 1024) + "{}");
  const inspection = await inspectRepository(f.root);
  expect(
    await createCompilerConfigurationInputResolver(inspection.snapshotRoot)(
      inspection.workspaces[0]!,
    ),
  ).toMatchObject({ complete: false });
});

it("bounds optimization metadata graphs while retaining conservative completeness", async () => {
  const { createCompilerConfigurationInputResolver } =
    await import("../../../../src/core/checks/compiler/config/configuration-paths.js");
  const f = await createInspectionFixture();
  await f.writeJson("package.json", { name: "metadata-count" });
  await f.write("src/value.ts", "export const value=1;");
  const parents = Array.from({ length: 65 }, (_, i) => `./config/${i}.md`);
  await f.writeJson("tsconfig.json", { extends: parents });
  for (const path of parents) await f.writeJson(path, {});
  const inspection = await inspectRepository(f.root);
  expect(
    await createCompilerConfigurationInputResolver(inspection.snapshotRoot)(
      inspection.workspaces[0]!,
    ),
  ).toMatchObject({ complete: false });
});

it("resolves competing relative extends and project references as TypeScript does", async () => {
  const { createCompilerConfigurationInputResolver } =
    await import("../../../../src/core/checks/compiler/config/configuration-paths.js");
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "competing" });
  await fixture.writeJson("lib.json", {});
  await fixture.writeJson("lib/tsconfig.json", {});
  const pathsFor = async (request: object) => {
    await fixture.writeJson("tsconfig.json", request);
    const inspection = await inspectRepository(fixture.root);
    const workspace = {
      ...inspection.workspaces[0]!,
      tsconfigPaths: ["tsconfig.json"],
    };
    return (
      await createCompilerConfigurationInputResolver(inspection.snapshotRoot)(
        workspace,
      )
    ).paths;
  };
  const extended = await pathsFor({ extends: "./lib" });
  expect(extended.has("lib.json")).toBe(true);
  expect(extended.has("lib/tsconfig.json")).toBe(false);
  const referenced = await pathsFor({ references: [{ path: "./lib" }] });
  expect(referenced.has("lib/tsconfig.json")).toBe(true);
  expect(referenced.has("lib.json")).toBe(false);
});
