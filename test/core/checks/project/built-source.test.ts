import { expect, it } from "vitest";
import { publishedSource } from "../../../../src/core/checks/project/built-source.js";

it.each([
  ["src/index.ts", "src/index.ts"],
  ["dist/cli.js", "src/cli.ts"],
  ["dist/cli.d.ts", "src/cli.ts"],
  ["dist/cli.mjs", "src/cli.mts"],
  ["dist/esm/cli.js", "src/cli.ts"],
  ["lib/cli.js", "src/cli.ts"],
  ["packages/a/build/cli.js", "packages/a/src/cli.ts"],
  ["dist/src/cli.js", "src/cli.ts"],
  ["dist/cli.js", "cli.ts"],
  ["dist/commands", "src/commands/index.ts"],
  ["lib/cli.js", "lib/cli.ts"],
])("traces %s to %s", (published, source) => {
  expect(publishedSource(published, new Set(["src/other.ts", source]))).toBe(
    source,
  );
});

it("prefers a file that exists to one it might be built from", () => {
  const files = new Set(["lib/cli.js", "src/cli.ts"]);
  expect(publishedSource("lib/cli.js", files)).toBe("lib/cli.js");
});

it("does not guess when no source matches", () => {
  const files = new Set(["src/cli.ts"]);
  expect(publishedSource("dist/main.js", files)).toBeUndefined();
  expect(publishedSource("dist/styles.css", files)).toBeUndefined();
});
