import { isAbsolute, join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isBelowPath,
  isContainedPath,
  leavesFolder,
  pathBelowRoot,
  relativeRepositoryPath,
} from "../../src/shared/repository-path.js";

const ROOT = join("/", "work", "project");

describe("paths inside a root", () => {
  it.each([
    ["src/app.ts", true],
    ["..config/app.ts", true],
    ["../project-copy/app.ts", false],
    ["../app.ts", false],
    ["..", false],
  ])("places %s", (path, inside) => {
    const target = join(ROOT, path);
    expect(isContainedPath(ROOT, target)).toBe(inside);
    expect(isBelowPath(ROOT, target)).toBe(inside);
    expect(pathBelowRoot(ROOT, target)).toBe(inside ? path : undefined);
  });

  it("contains the root itself, but not below itself", () => {
    expect(isContainedPath(ROOT, ROOT)).toBe(true);
    expect(isBelowPath(ROOT, ROOT)).toBe(false);
    expect(pathBelowRoot(ROOT, ROOT)).toBeUndefined();
  });
});

describe("comparing two paths", () => {
  const PATHS = [
    "/",
    "/work",
    "/work/",
    "/work/project",
    "/work//project",
    "/work/./project/",
    "/work/project/src/..",
    "/work/project/src/../../project-copy/a.ts",
    "/work/project/..",
    "/work/project/.",
    "/work/project/.git/config",
    "/work/project/..config/...",
    "/work/project/src/app.ts",
    "/work/project-copy/src/app.ts",
    "",
    ".",
    "..",
    "src/app.ts",
    "./src",
    process.cwd(),
    join(process.cwd(), "src/app.ts"),
  ];

  it.each(PATHS)("agrees with Node from %j", (root) => {
    for (const path of PATHS) {
      const expected = relative(root, path);
      const outside = isAbsolute(expected) || expected.split(sep)[0] === "..";
      expect([path, relativeRepositoryPath(root, path)]).toEqual([
        path,
        expected.split(sep).join("/"),
      ]);
      expect([path, isContainedPath(root, path)]).toEqual([path, !outside]);
    }
  });
});

describe("relative paths that leave their folder", () => {
  it.each([
    ["..", true],
    ["../app.ts", true],
    ["../../app.ts", true],
    ["", false],
    [".", false],
    ["..config", false],
    ["..config/app.ts", false],
    ["src/app.ts", false],
  ])("checks %j", (path, leaves) => {
    expect(leavesFolder(path)).toBe(leaves);
  });
});
