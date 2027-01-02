import { describe, expect, it, vi } from "vitest";
import { loadSnapshotProjectSet } from "../../../../src/core/checks/compiler/projects.js";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { keepsSameImports } from "../../../../src/features/types/domain/same-imports.js";
import { changeSetOf } from "../../../helpers/change-set.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

vi.mock("../../../../src/core/checks/compiler/projects.js", { spy: true });

async function keeps(before: string, after: string, path = "src/value.ts") {
  const value = await fixtures();
  await value.baseline.write(path, before);
  await value.staged.write(path, after);
  return keepsSameImports(await context(value, changes(path)));
}

const IMPORTS = `import { a } from "./a";
import b = require("./b");
export * from "./c";
export type D = import("./d").D;
export const e = () => import("./e");
`;

describe("keepsSameImports", () => {
  it("accepts an edit that leaves every import alone", async () => {
    expect(
      await keeps(IMPORTS, `${IMPORTS}export const text = 'from "./x"';\n`),
    ).toBe(true);
    expect(await keeps(IMPORTS, IMPORTS.replace("{ a }", "{ a, other }"))).toBe(
      true,
    );
  });

  it.each(["a", "b", "c", "d", "e"])(
    "notices when the import of ./%s changes",
    async (name) => {
      const changed = IMPORTS.replace(`"./${name}"`, '"./other"');
      expect(changed).not.toBe(IMPORTS);
      expect(await keeps(IMPORTS, changed)).toBe(false);
    },
  );

  it("notices an import after an apostrophe in JSX", async () => {
    const code = (path: string) =>
      `export const view = <p>don't</p>;\nexport const load = () => import("${path}");\n`;
    expect(await keeps(code("./a"), code("./b"), "src/view.tsx")).toBe(false);
    expect(await keeps(code("./a"), code("./a"), "src/view.tsx")).toBe(true);
  });

  it.each([
    ["a file without imports or exports", "const a = 1;\n"],
    ["global types", "export {};\ndeclare global { interface A {} }\n"],
    ["types of another module", 'export {};\ndeclare module "a" {}\n'],
    ["a reference comment", '/// <reference types="a" />\nexport {};\n'],
    ["its own JSX setting", "/** @jsxImportSource a */\nexport {};\n"],
    [
      "a resolution mode",
      'import type { A } from "a" with { "resolution-mode": "import" };\n',
    ],
  ])("does not decide about %s", async (_name, source) => {
    expect(await keeps(source, `${source}// note\n`)).toBe(false);
    expect(await keeps(source, "export {};\n")).toBe(false);
  });

  it("does not decide about JavaScript, whose comments can import", async () => {
    expect(await keeps("export {};\n", "export {};\n", "src/value.js")).toBe(
      false,
    );
  });

  it("does not decide when files were added, deleted or renamed", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged])
      for (const name of ["old", "value"])
        await fixture.write(`src/${name}.ts`, "export {};\n");
    const keepsWith = async (
      change: Parameters<typeof changeSetOf>[0][number],
    ) => keepsSameImports(await context(value, changeSetOf([change])));
    const path = "src/value.ts";
    expect(await keepsWith({ path, status: "modified", addedRanges: [] })).toBe(
      true,
    );
    for (const status of ["added", "deleted"] as const)
      expect(await keepsWith({ path, status, addedRanges: [] })).toBe(false);
    expect(
      await keepsWith({
        path,
        status: "renamed",
        previousPath: "src/old.ts",
        addedRanges: [],
      }),
    ).toBe(false);
  });
});

it.each([
  ["once when the imports stay", "export const value = 2;\n", 1],
  ["for both versions when one is new", 'export * from "./other";\n', 2],
])("loads the project %s", async (_name, after, loads) => {
  const value = await fixtures();
  for (const fixture of [value.baseline, value.staged, value.live]) {
    await fixture.writeJson("tsconfig.json", { include: ["src"] });
    await fixture.write("src/other.ts", "export const other = 1;\n");
  }
  await value.baseline.write("src/value.ts", "export const value = 1;\n");
  await value.staged.write("src/value.ts", after);
  vi.mocked(loadSnapshotProjectSet).mockClear();
  await typescriptAdapter.collect(await context(value));
  expect(loadSnapshotProjectSet).toHaveBeenCalledTimes(loads);
});
