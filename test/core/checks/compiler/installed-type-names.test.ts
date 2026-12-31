import { mkdir, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { CapturedDependencies } from "../../../../src/core/checks/cache/captured-dependencies.js";
import { createSnapshotProgram } from "../../../../src/core/checks/compiler/host/compiler-host.js";
import { installedTypeNames } from "../../../../src/core/checks/compiler/installed-type-names.js";
import { createInspectionFixture } from "../../project/fixture.js";

/** A repository whose `@types/environment` is linked the way pnpm does it. */
async function pnpmRepository() {
  const fixture = await createInspectionFixture();
  const store = "node_modules/.pnpm/environment@1/node_modules/@types";
  await fixture.writeJson(`${store}/environment/package.json`, {
    name: "@types/environment",
    version: "1.0.0",
    types: "index.d.ts",
  });
  await fixture.write(
    `${store}/environment/index.d.ts`,
    "declare const installedGlobal: number;\n",
  );
  const types = join(fixture.root, "node_modules/@types");
  await mkdir(types, { recursive: true });
  await symlink(
    join(fixture.root, store, "environment"),
    join(types, "environment"),
    "junction",
  );
  return { fixture, types };
}

describe("installed global types", () => {
  it("include linked packages, but not broken links or files", async () => {
    const { fixture, types } = await pnpmRepository();
    await symlink(join(types, "gone"), join(types, "broken"), "junction");
    await fixture.write("node_modules/@types/notes.txt", "text");
    const dependencies = new CapturedDependencies({
      repositoryRoot: fixture.root,
    });
    expect(installedTypeNames(dependencies, [types])).toEqual(["environment"]);
  });

  it("are visible to a pnpm project", async () => {
    const { fixture } = await pnpmRepository();
    const { program } = createSnapshotProgram({
      repositoryRoot: fixture.root,
      files: { "value.ts": "export const value: number = installedGlobal;\n" },
      rootNames: ["value.ts"],
      options: {
        strict: true,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
      },
    });
    expect(
      program
        .getSemanticDiagnostics(program.getSourceFile("value.ts"))
        .map(({ messageText }) => messageText),
    ).toEqual([]);
  });
});
