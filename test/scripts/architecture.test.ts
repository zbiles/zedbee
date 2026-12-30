import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const MAX_FILE_LINES = 400;
const MAX_FUNCTION_LINES = 80;
const MAX_PARAMETERS = 4;

const PROJECT_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Every code file of the folders that build, release and measure the package. */
const FILES = ["scripts", "bench"].flatMap((folder) =>
  readdirSync(join(PROJECT_ROOT, folder), { recursive: true })
    .map((entry) => join(PROJECT_ROOT, folder, String(entry)))
    .filter((path) => /\.[cm]?[jt]s$/u.test(path))
    .map((path) => ({
      path: relative(PROJECT_ROOT, path).split(sep).join("/"),
      text: readFileSync(path, "utf8"),
    })),
);

/** Describes each function that is too long or takes too many parameters. */
function oversizedFunctions(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const lineAt = (position: number) =>
    source.getLineAndCharacterOfPosition(position).line;
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) {
      const first = lineAt(node.getStart());
      const lines = lineAt(node.end) - first + 1;
      if (lines > MAX_FUNCTION_LINES)
        found.push(`${path}:${first + 1} has a ${lines}-line function`);
      if (node.parameters.length > MAX_PARAMETERS)
        found.push(
          `${path}:${first + 1} takes ${node.parameters.length} parameters`,
        );
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe("script and benchmark size", () => {
  it("finds both folders", () => {
    const paths = FILES.map(({ path }) => path);
    expect(paths).toContain("scripts/release-check.mjs");
    expect(paths).toContain("bench/run.mts");
  });

  it(`keeps files within ${MAX_FILE_LINES} lines`, () => {
    expect(
      FILES.filter(
        ({ text }) => text.split("\n").length - 1 > MAX_FILE_LINES,
      ).map(({ path }) => path),
    ).toEqual([]);
  });

  it(`keeps functions within ${MAX_FUNCTION_LINES} lines and ${MAX_PARAMETERS} parameters`, () => {
    expect(
      FILES.flatMap(({ path, text }) => oversizedFunctions(path, text)),
    ).toEqual([]);
  });

  it("measures each function on its own", () => {
    const body = "\n".repeat(MAX_FUNCTION_LINES);
    expect(oversizedFunctions("a.mjs", `function a() {${body}}`)).toHaveLength(
      1,
    );
    expect(oversizedFunctions("a.mjs", `function a() {}${body}`)).toEqual([]);
    expect(
      oversizedFunctions("a.mjs", "const a = (b, c, d, e, f) => b;"),
    ).toHaveLength(1);
  });
});
