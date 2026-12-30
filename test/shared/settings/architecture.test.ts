import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SOURCE_ROOT = fileURLToPath(new URL("../../../src", import.meta.url));

/** The only files that may mention the variable object, and why. */
const ALLOWED = {
  "shared/settings/environment.ts": "the one place variables are read",
  "features/init/data/install-dependency.mjs":
    "also ships alone inside the agent plugin",
  "checkout/worktree-packages.mjs": "runs before any package is installed",
  "features/hooks/domain/install.ts":
    "text of a script written into the user's project",
  "features/telemetry/contract/finding-catalog.ts":
    "text of an ESLint rule description",
};

it("reads environment variables in one place", () => {
  const readers = readdirSync(SOURCE_ROOT, { recursive: true })
    .map((entry) => join(SOURCE_ROOT, String(entry)))
    .filter((path) => /\.(?:ts|tsx|mjs)$/u.test(path))
    .filter((path) => readFileSync(path, "utf8").includes("process.env"))
    .map((path) => relative(SOURCE_ROOT, path).split(sep).join("/"));
  expect(readers.sort()).toEqual(Object.keys(ALLOWED).sort());
});

/** Numbers that describe a format or a drawing rather than a limit. */
const LIMIT_DECLARATION =
  /const [A-Z0-9_]*(?:BYTES|LIMIT|TIMEOUT|_MS|MAX_|BATCH|CONCURRENCY)[A-Z0-9_]* = [\d_]+/u;

const INLINE_LIMIT =
  /\d \* 1024\b|\b1024 \* \d|(?:timeout|timeoutMs|maxBuffer): [\d_]+|AbortSignal\.timeout\([\d_]+\)/u;

it("declares limits and timeouts in one place", () => {
  const strays = readdirSync(SOURCE_ROOT, { recursive: true })
    .map(String)
    .filter(
      (path) =>
        /\.tsx?$/u.test(path) && !path.startsWith(join("shared", "settings")),
    )
    .flatMap((path) =>
      readFileSync(join(SOURCE_ROOT, path), "utf8")
        .split("\n")
        .filter(
          (line) => LIMIT_DECLARATION.test(line) || INLINE_LIMIT.test(line),
        )
        .map((line) => `${path}: ${line.trim()}`),
    );
  expect(strays).toEqual([]);
});
