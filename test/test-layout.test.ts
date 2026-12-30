import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const TEST_ROOT = fileURLToPath(new URL(".", import.meta.url));
const SOURCE_ROOT = join(TEST_ROOT, "../src");

const folderUnder = (root: string, path: string) =>
  relative(root, dirname(path)).split(sep).join("/");

/** Tests of one module or folder. The others cover the whole program. */
const TEST_FILES = ["core", "features", "shared"].flatMap((group) =>
  readdirSync(join(TEST_ROOT, group), { recursive: true })
    .map((entry) => join(TEST_ROOT, group, String(entry)))
    .filter((path) => /\.test\.tsx?$/u.test(path)),
);

/** The source files a test imports. */
function testedFiles(path: string): string[] {
  const { importedFiles } = ts.preProcessFile(readFileSync(path, "utf8"));
  const files = importedFiles
    .filter(({ fileName }) => fileName.startsWith("."))
    .map(({ fileName }) => resolve(dirname(path), fileName))
    .filter((target) => !relative(SOURCE_ROOT, target).startsWith(".."));
  return [...new Set(files)];
}

describe("test folders", () => {
  it("mirror the source folders", () => {
    const missing = TEST_FILES.map((path) =>
      folderUnder(TEST_ROOT, path),
    ).filter((folder) => !existsSync(join(SOURCE_ROOT, folder)));
    expect([...new Set(missing)]).toEqual([]);
  });

  it("hold the tests of their own source files", () => {
    const misplaced = TEST_FILES.flatMap((path) => {
      const [only, ...others] = testedFiles(path);
      if (only === undefined || others.length > 0) return [];
      const expected = folderUnder(SOURCE_ROOT, only);
      return folderUnder(TEST_ROOT, path) === expected
        ? []
        : [`${relative(TEST_ROOT, path)} belongs in ${expected}`];
    });
    expect(misplaced).toEqual([]);
  });
});
