import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const MAX_TEST_FILE_LINES = 800;

const TEST_ROOT = fileURLToPath(new URL(".", import.meta.url));

/** Splits by behavior: `command.hook-setup.test.ts`, not `command-2.test.ts`. */
it(`keeps test files within ${MAX_TEST_FILE_LINES} lines`, () => {
  const long = readdirSync(TEST_ROOT, { recursive: true })
    .map((entry) => String(entry).split(sep).join("/"))
    .filter((path) => /\.test\.tsx?$/u.test(path))
    .map((path) => ({
      path,
      lines: readFileSync(join(TEST_ROOT, path), "utf8").split("\n").length - 1,
    }))
    .filter(({ lines }) => lines > MAX_TEST_FILE_LINES);
  expect(long).toEqual([]);
});
