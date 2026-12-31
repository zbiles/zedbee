import { describe, expect, it } from "vitest";
import ts from "typescript";
import { createSnapshotProgram } from "../../../../../src/core/checks/compiler/host/compiler-host.js";
import { createInspectionFixture } from "../../../project/fixture.js";

async function programImporting(specifier: string, declarations = "") {
  const { root } = await createInspectionFixture();
  return createSnapshotProgram({
    repositoryRoot: root,
    files: {
      "src/env.d.ts": declarations,
      "src/value.ts": `import value from ${JSON.stringify(specifier)};\nexport const copy: string = value;\n`,
    },
    rootNames: ["src/env.d.ts", "src/value.ts"],
    options: {
      strict: true,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      types: [],
    },
  }).program;
}

function errorCodes(program: ts.Program): number[] {
  return program
    .getSemanticDiagnostics(program.getSourceFile("src/value.ts"))
    .map(({ code }) => code);
}

describe("imports that name no repository file", () => {
  it.each([
    ["/vite.svg", "*.svg"],
    ["virtual:pwa-register", "virtual:pwa-register"],
    ["cloudflare:workers", "cloudflare:workers"],
  ])("uses the declared type of %s", async (specifier, declared) => {
    const program = await programImporting(
      specifier,
      `declare module "${declared}" { const value: string; export default value; }`,
    );
    expect(errorCodes(program)).toEqual([]);
  });

  it.each(["/vite.svg", "virtual:pwa-register"])(
    "reports %s as missing when nothing declares it",
    async (specifier) => {
      expect(errorCodes(await programImporting(specifier))).toEqual([2307]);
    },
  );

  it("never reads an absolute path from the disk", async () => {
    const outside = await createInspectionFixture();
    await outside.write("secret.ts", 'export default "secret";\n');
    const program = await programImporting(`${outside.root}/secret`);
    expect(errorCodes(program)).toEqual([2307]);
    expect(
      program
        .getSourceFiles()
        .some(({ fileName }) => fileName.includes("secret")),
    ).toBe(false);
  });

  it.each([
    "../../outside",
    "file:///private/outside.ts",
    "https://example.invalid/outside.ts",
    "data:text/javascript,1",
    "//server/share/outside",
    "C:/outside",
    "C:\\outside",
  ])("still refuses %s", async (specifier) => {
    await expect(programImporting(specifier)).rejects.toThrow(
      "Unsafe TypeScript module path",
    );
  });
});
