import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const MAX_TEST_FILE_LINES = 800;

/** Files that are still too long. Take a file off this list when it is split. */
const LONG_FILES: readonly string[] = ["licensing/production-licenses.test.ts"];

const TEST_ROOT = fileURLToPath(new URL(".", import.meta.url));

/** Splits by behavior: `command.hook-setup.test.ts`, not `command-2.test.ts`. */
it(`keeps test files within ${MAX_TEST_FILE_LINES} lines`, () => {
  const long = readdirSync(TEST_ROOT, { recursive: true })
    .map((entry) => String(entry).split(sep).join("/"))
    .filter((path) => /\.test\.tsx?$/u.test(path))
    .filter((path) => !LONG_FILES.includes(path))
    .map((path) => ({
      path,
      lines: readFileSync(join(TEST_ROOT, path), "utf8").split("\n").length - 1,
    }))
    .filter(({ lines }) => lines > MAX_TEST_FILE_LINES);
  expect(long).toEqual([]);
});
