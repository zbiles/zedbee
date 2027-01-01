import path from "node:path";
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { CapturedDependencies } from "../../../../../src/core/checks/cache/captured-dependencies.js";
import { createSnapshotProgram } from "../../../../../src/core/checks/compiler/host/compiler-host.js";
import { createInspectionFixture } from "../../../project/fixture.js";

const OPTIONS: ts.CompilerOptions = {
  module: ts.ModuleKind.NodeNext,
  moduleResolution: ts.ModuleResolutionKind.NodeNext,
  target: ts.ScriptTarget.ES2022,
  strict: true,
  types: [],
};

/** Two projects of one check that use the same installed package. */
async function programs(second: ts.CompilerOptions, main = "") {
  const fixture = await createInspectionFixture();
  await fixture.write(
    "node_modules/sample/package.json",
    '{"name":"sample","types":"index.d.ts"}',
  );
  await fixture.write(
    "node_modules/sample/index.d.ts",
    "export interface Box { value: number }\n",
  );
  const dependencies = new CapturedDependencies({
    repositoryRoot: fixture.root,
  });
  const files = {
    "main.ts": `import type { Box } from "sample";
export const box: Box = { value: 1 };
${main}`,
    "augment.ts":
      'declare module "sample" { interface Box { extra: string } }\nexport {};\n',
    "main.test.ts": `import { Safe } from "./main.js";
export const read = new Safe()["secret"];
`,
  };
  const create = (rootNames: string[], options: ts.CompilerOptions) =>
    createSnapshotProgram({
      repositoryRoot: fixture.root,
      snapshotRoot: path.join(fixture.root, "snapshot"),
      files,
      rootNames,
      options,
      dependencies,
    }).program;
  const file = (program: ts.Program, name: string) =>
    program.getSourceFiles().find(({ fileName }) => fileName.endsWith(name));
  return {
    first: create(["main.ts"], OPTIONS),
    second: create(["main.ts"], { ...OPTIONS, ...second }),
    withTest: create(["main.test.ts", "main.ts"], OPTIONS),
    build: create(["main.ts"], { ...OPTIONS, noUnusedLocals: true }),
    augmented: create(["main.ts", "augment.ts"], OPTIONS),
    file,
  };
}

const codes = (program: ts.Program) =>
  ts.getPreEmitDiagnostics(program).map(({ code }) => code);

describe("files shared by the projects of one check", () => {
  it("parses an installed file once when the options that affect parsing match", async () => {
    const { first, second, file } = await programs({ outDir: "dist" });
    for (const name of ["sample/index.d.ts", "lib.es2022.d.ts"]) {
      expect(file(first, name)).toBeDefined();
      expect(file(second, name)).toBe(file(first, name));
    }
  });

  it("parses it again for a different target", async () => {
    const { first, second, file } = await programs({
      target: ts.ScriptTarget.ES2024,
    });
    expect(file(second, "sample/index.d.ts")).toBeDefined();
    expect(file(second, "sample/index.d.ts")).not.toBe(
      file(first, "sample/index.d.ts"),
    );
  });

  it("keeps what one project adds to a package out of the others", async () => {
    const { first, second, augmented, file } = await programs({});
    expect(file(augmented, "sample/index.d.ts")).toBe(
      file(first, "sample/index.d.ts"),
    );
    expect(codes(first)).toEqual([]);
    expect(codes(augmented)).toEqual([2741]);
    expect(codes(second)).toEqual([]);
  });

  // The checker marks what is used on the parsed file itself.
  it("reports what a project leaves unused when another uses it", async () => {
    const { withTest, build } = await programs(
      {},
      "export class Safe { private secret = 1; }\n",
    );
    expect(codes(withTest)).toEqual([]);
    expect(codes(build)).toEqual([6133]);
  });

  it("applies each project's own rule for unreachable code", async () => {
    const { first, second } = await programs(
      { allowUnreachableCode: false },
      "export function stop(): number { return 1; box.value; }\n",
    );
    expect(codes(first)).toEqual([]);
    expect(codes(second)).toEqual([7027]);
  });
});
