import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  isBelowPath,
  isContainedPath,
  leavesFolder,
  pathBelowRoot,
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
