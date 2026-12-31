import { realpath } from "node:fs/promises";
import { join } from "node:path";
import * as ts from "typescript";
import { expect, it } from "vitest";
import { filterCapturedCompilerFiles } from "../../../../src/core/checks/compiler/captured-directory.js";
import { createInspectionFixture } from "../../project/fixture.js";

const FILES = [
  "config/main.ts",
  "src/index.ts",
  "src/deep/nested.ts",
  "src/view.tsx",
  "src/data.json",
  "src/library.min.js",
  "src/.hidden/tool.ts",
  "src/.dot.ts",
  "app/(main)/page.ts",
  "app/[slug]/page.ts",
  "types/global.d.ts",
  "test/index.test.ts",
];

it.each<{
  root: string;
  includes: string[] | undefined;
  excludes?: string[];
}>([
  { root: ".", includes: ["**/*"] },
  { root: ".", includes: undefined },
  { root: ".", includes: ["src"] },
  { root: ".", includes: ["./src/"] },
  { root: ".", includes: ["src/*"] },
  { root: ".", includes: ["src/**/*.tsx", "src/.hidden/*"] },
  { root: ".", includes: ["app/(main)/**/*.ts"] },
  { root: ".", includes: ["app/[slug]/**/*"] },
  { root: ".", includes: ["**/*"], excludes: ["src/deep", "**/*.test.ts"] },
  { root: ".", includes: ["**/*"], excludes: ["src/*"] },
  { root: "config", includes: ["../src/**/*", "../types"] },
  { root: "config", includes: ["../src", "."], excludes: ["../src/deep"] },
])(
  "lists what TypeScript lists for $includes without $excludes from $root",
  async ({ root, includes, excludes }) => {
    const fixture = await createInspectionFixture();
    const base = await realpath(fixture.root);
    for (const file of FILES) await fixture.write(file, "");
    const directory = join(base, root);
    const extensions = [".ts", ".tsx", ".d.ts", ".js"];

    const listed = filterCapturedCompilerFiles(
      FILES.map((file) => join(base, file)),
      directory,
      { extensions, excludes, includes, depth: undefined },
    );

    expect(listed).toEqual(
      ts.sys.readDirectory(directory, extensions, excludes, includes),
    );
    expect(listed.length).toBeGreaterThan(0);
  },
);
