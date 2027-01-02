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

/** Check names and default settings, which tests use without testing them. */
const BACKGROUND = /^core\/(?:catalog|configuration)(?:\/|$)/u;

/** Where an import points, or `undefined` for a package. */
function importTarget(path: string, specifier: string): string | undefined {
  const [, root, rest] = /^#(src|test)\/(.+)$/u.exec(specifier) ?? [];
  if (rest !== undefined)
    return join(root === "src" ? SOURCE_ROOT : TEST_ROOT, rest);
  return specifier.startsWith(".")
    ? resolve(dirname(path), specifier)
    : undefined;
}

/** The project files a test imports, apart from background ones. */
function testedFiles(path: string): string[] {
  const { importedFiles } = ts.preProcessFile(readFileSync(path, "utf8"));
  const files = importedFiles
    .map(({ fileName }) => importTarget(path, fileName))
    .filter((target) => target !== undefined)
    .filter(
      (target) =>
        BACKGROUND.test(folderUnder(TEST_ROOT, path)) ||
        !BACKGROUND.test(folderUnder(SOURCE_ROOT, target)),
    );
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
      // A helper or a second source file means no single folder owns the test.
      if (only === undefined || others.length > 0) return [];
      const expected = folderUnder(SOURCE_ROOT, only);
      if (expected.startsWith("..")) return [];
      return folderUnder(TEST_ROOT, path) === expected
        ? []
        : [`${relative(TEST_ROOT, path)} belongs in ${expected}`];
    });
    expect(misplaced).toEqual([]);
  });
});
