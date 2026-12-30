import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SOURCE_ROOT = fileURLToPath(new URL("../../src", import.meta.url));

/** The only files that may mention the variable object, and why. */
const ALLOWED = {
  "settings/environment.ts": "the one place variables are read",
  "init/install-dependency.mjs": "also ships alone inside the agent plugin",
  "hooks/install.ts": "text of a script written into the user's project",
  "telemetry/finding-catalog.ts": "text of an ESLint rule description",
};

it("reads environment variables in one place", () => {
  const readers = readdirSync(SOURCE_ROOT, { recursive: true })
    .map((entry) => join(SOURCE_ROOT, String(entry)))
    .filter((path) => /\.(?:ts|tsx|mjs)$/u.test(path))
    .filter((path) => readFileSync(path, "utf8").includes("process.env"))
    .map((path) => relative(SOURCE_ROOT, path).split(sep).join("/"));
  expect(readers.sort()).toEqual(Object.keys(ALLOWED).sort());
});
