import { beforeEach, describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

const MAIN = "src/main.ts";
const USES_GLOBAL = "export const size: number = UI_SIZE;\n";
const usesWidth = (from: string) =>
  `import { width } from "${from}";\nexport const size: number = width;\n`;

interface Project {
  readonly main: string;
  readonly config?: object;
  readonly options?: object;
}

let value: Awaited<ReturnType<typeof fixtures>>;

beforeEach(async () => {
  value = await fixtures();
  await value.live.writeJson("node_modules/ui/package.json", {
    name: "ui",
    version: "1.0.0",
  });
  await value.live.write(
    "node_modules/ui/dist/index.d.ts",
    "export declare const width: number;\n",
  );
  await value.live.write(
    "node_modules/ui/globals.d.ts",
    "declare const UI_SIZE: number;\n",
  );
});

async function check({ main, config, options }: Project) {
  for (const fixture of [value.baseline, value.staged]) {
    await fixture.write(MAIN, "export {};\n");
    await fixture.writeJson("tsconfig.json", {
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        types: [],
        ...options,
      },
      include: ["src"],
      ...config,
    });
  }
  await value.staged.write(MAIN, main);
  const { targetObservations } = await typescriptAdapter.collect(
    await context(value, changes(MAIN)),
  );
  return targetObservations.map(({ rule }) => rule);
}

describe("projects that point into node_modules", () => {
  it.each<[string, Project]>([
    [
      "an alias for one of its folders",
      {
        main: usesWidth("~ui/index"),
        options: { paths: { "~ui/*": ["./node_modules/ui/dist/*"] } },
      },
    ],
    [
      "an alias that gives a package another one's types",
      {
        main: usesWidth("other"),
        options: { paths: { other: ["./node_modules/ui/dist/index.d.ts"] } },
      },
    ],
    ["a relative import", { main: usesWidth("../node_modules/ui/dist/index") }],
    [
      "a reference comment",
      {
        main: `/// <reference path="../node_modules/ui/globals.d.ts" />\n${USES_GLOBAL}`,
      },
    ],
    [
      "an included file",
      {
        main: USES_GLOBAL,
        config: { include: ["src", "node_modules/ui/globals.d.ts"] },
      },
    ],
    [
      "an included folder",
      { main: USES_GLOBAL, config: { include: ["src", "./node_modules/ui"] } },
    ],
    [
      "a listed file",
      {
        main: USES_GLOBAL,
        config: {
          include: undefined,
          files: [MAIN, "node_modules/ui/globals.d.ts"],
        },
      },
    ],
  ])("follows %s", async (_way, project) => {
    expect(await check(project)).toEqual([]);
  });

  it("prefers the alias over an installed package of the same name", async () => {
    await value.live.writeJson("node_modules/other/package.json", {
      name: "other",
      types: "index.d.ts",
    });
    await value.live.write(
      "node_modules/other/index.d.ts",
      "export declare const width: string;\n",
    );
    const paths = { other: ["./node_modules/ui/dist/index.d.ts"] };
    const project = { main: usesWidth("other"), options: { paths } };
    expect(await check(project)).toEqual([]);
  });

  it("applies the alias to what installed packages import", async () => {
    for (const [name, text] of Object.entries({
      other: "export interface Node { other: true }\n",
      lib: 'import { Node } from "other";\nexport declare function show(node: Node): void;\n',
      ui: "export interface Node { ui: true }\nexport declare const node: Node;\n",
    })) {
      await value.live.writeJson(`node_modules/${name}/package.json`, { name });
      await value.live.write(`node_modules/${name}/index.d.ts`, text);
    }
    const main =
      'import { node } from "other";\nimport { show } from "lib";\nshow(node);\n';
    const paths = { other: ["./node_modules/ui/index.d.ts"] };
    expect(await check({ main, options: { paths } })).toEqual([]);
  });

  it.each([false, true])(
    "knows a file by one name (preserveSymlinks: %s)",
    async (preserveSymlinks) => {
      await value.live.write(
        "node_modules/ui/index.d.ts",
        "export declare class Box { private size: number; }\n",
      );
      const main =
        'import { Box } from "ui";\nimport { Box as Same } from "../node_modules/ui/index";\nexport const box: Box = new Same();\n';
      expect(await check({ main, options: { preserveSymlinks } })).toEqual([]);
    },
  );

  it("tries the targets of an alias in order", async () => {
    for (const fixture of [value.baseline, value.staged])
      await fixture.write("src/stub.ts", 'export const width = "";\n');
    const paths = {
      other: ["./node_modules/ui/dist/index.d.ts", "./src/stub.ts"],
    };
    const project = { main: usesWidth("other"), options: { paths } };
    expect(await check(project)).toEqual([]);
  });

  it("still reports a file that the package does not have", async () => {
    const paths = { "~ui/*": ["./node_modules/ui/dist/*"] };
    const project = { main: usesWidth("~ui/missing"), options: { paths } };
    expect(await check(project)).toEqual(["typescript/TS2307"]);
  });
});

it("loads the project's own files named in `types`", async () => {
  for (const fixture of [value.baseline, value.staged])
    await fixture.write("env.d.ts", "declare const UI_SIZE: number;\n");
  const options = { types: ["./env.d.ts"] };
  expect(await check({ main: USES_GLOBAL, options })).toEqual([]);
});
