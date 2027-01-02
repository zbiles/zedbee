import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";

const SOURCE_ROOT = fileURLToPath(new URL("../../../../src", import.meta.url));

/** Modules a file loads as it starts: not types, and not dynamic imports. */
function startupModules(path: string, text: string): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  return source.statements.flatMap((statement) => {
    const loads =
      (ts.isImportDeclaration(statement) &&
        !statement.importClause?.isTypeOnly) ||
      (ts.isExportDeclaration(statement) && !statement.isTypeOnly);
    return loads &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteral(statement.moduleSpecifier)
      ? [statement.moduleSpecifier.text]
      : [];
  });
}

/** The source file an import names, or `undefined` for a package. */
function sourceFile(path: string, specifier: string): string | undefined {
  const module = specifier.replace(/\.js$/u, ".ts");
  if (module.startsWith("#src/"))
    return join(SOURCE_ROOT, module.slice("#src/".length));
  return module.startsWith(".") ? resolve(dirname(path), module) : undefined;
}

it("default descriptors and worker infrastructure have no eager engine imports", async () => {
  const seen = new Set<string>();
  const external = new Set<string>();
  async function visit(path: string): Promise<void> {
    if (seen.has(path)) return;
    seen.add(path);
    for (const specifier of startupModules(
      path,
      await readFile(path, "utf8"),
    )) {
      const file = sourceFile(path, specifier);
      if (file !== undefined) await visit(file);
      else if (!specifier.startsWith("node:")) external.add(specifier);
    }
  }
  await visit(
    fileURLToPath(
      new URL(
        "../../../../src/features/check-engine/domain/descriptors.ts",
        import.meta.url,
      ),
    ),
  );
  await visit(
    fileURLToPath(
      new URL(
        "../../../../src/features/check-workers/data/worker.ts",
        import.meta.url,
      ),
    ),
  );
  const engines = [...external].filter((name) =>
    /(?:eslint|prettier|typescript|ast-grep|secretlint|knip|jscpd|dependency-cruiser)/u.test(
      name,
    ),
  );
  expect(engines).toEqual([]);
});
