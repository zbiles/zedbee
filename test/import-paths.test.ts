import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const FILES = ["src", "test"].flatMap((folder) =>
  readdirSync(join(ROOT, folder), { recursive: true })
    .map((entry) => join(ROOT, folder, String(entry)))
    .filter((path) => /\.tsx?$/u.test(path)),
);

const MOCK = /^vi\.(?:mock|doMock|unmock|doUnmock|importActual|importMock)$/u;

/** Every module a file names, including the ones its tests replace. */
function namedModules(path: string, text: string): string[] {
  const modules: string[] = [];
  const visit = (node: ts.Node): void => {
    let named: ts.Node | undefined;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      named = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      named = node.argument.literal;
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        MOCK.test(node.expression.getText()))
    )
      named = node.arguments[0];
    if (named !== undefined && ts.isStringLiteralLike(named))
      modules.push(named.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  return modules;
}

/** Relative imports that `#src` or `#test` should name instead. */
function longImports(path: string, text: string): string[] {
  const [from] = relative(ROOT, path).split(sep);
  return namedModules(path, text).filter((specifier) => {
    if (!specifier.startsWith("../")) return false;
    const [to] = relative(ROOT, resolve(dirname(path), specifier)).split(sep);
    if (to !== "src" && to !== "test") return false;
    return to !== from || specifier.startsWith("../../");
  });
}

it("imports distant files through #src and #test", () => {
  expect(
    FILES.flatMap((path) =>
      longImports(path, readFileSync(path, "utf8")).map(
        (specifier) => `${relative(ROOT, path)} imports ${specifier}`,
      ),
    ),
  ).toEqual([]);
});

it.each([
  ["src/features/fix/cli/a.ts", 'import "../../scan/index.js";', 1],
  ["src/features/fix/cli/a.ts", 'import "../domain/b.js";', 0],
  ["test/a.test.ts", 'vi.mock("../src/a.js");', 1],
  ["test/features/a.test.ts", 'import "../../package.json";', 0],
])("checks %s: %s", (path, text, count) => {
  expect(longImports(join(ROOT, path), text)).toHaveLength(count);
});
