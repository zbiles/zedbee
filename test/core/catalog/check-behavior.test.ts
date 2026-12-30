import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { CHECK_IDS } from "../../../src/core/catalog/check-ids.js";

const SOURCE_ROOT = fileURLToPath(new URL("../../../src", import.meta.url));

/**
 * Code that owns one check, or a typed setting only some checks have. Anywhere
 * else, add a trait to `src/core/catalog/check-definitions.ts` and read that.
 */
const OWNERS = [
  // Each check's own analyzer.
  "features/lint/",
  "features/managed-eslint/",
  "features/formatting/",
  "features/python/",
  "features/react/",
  // Builds one adapter per check, where the id selects its type.
  "features/check-engine/domain/descriptors.ts",
  "features/check-engine/data/runner/registry.ts",
  // Words that describe each check.
  "features/check-catalog/",
  // Settings that exist only for some checks.
  "core/configuration/",
  "features/init/domain/eslint-setup.ts",
  // Selects the events the telemetry schema allows.
  "features/telemetry/domain/finding-rules.ts",
];

function namesCheck(node: ts.Node): node is ts.StringLiteral {
  return (
    ts.isStringLiteral(node) &&
    (CHECK_IDS as readonly string[]).includes(node.text)
  );
}

function checkComparisons(path: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isCaseClause(node) && namesCheck(node.expression)) ||
      (ts.isBinaryExpression(node) &&
        /^[!=]==?$/u.test(node.operatorToken.getText()) &&
        (namesCheck(node.left) || namesCheck(node.right)))
    )
      found.push(`${path}: ${node.getText().split("\n")[0]}`);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true));
  return found;
}

describe("check behavior", () => {
  it("recognizes a comparison with a check id", () => {
    expect(checkComparisons("a.ts", 'if (id === "lint") run();')).toHaveLength(
      1,
    );
    expect(checkComparisons("a.ts", 'if (id === "other") run();')).toEqual([]);
  });

  it("comes from the check's definition, not from comparing ids", () => {
    const comparisons = readdirSync(SOURCE_ROOT, { recursive: true })
      .map(String)
      .filter((path) => /\.tsx?$/u.test(path))
      .map((path) => path.split(sep).join("/"))
      .filter((path) => !OWNERS.some((owner) => path.startsWith(owner)))
      .flatMap((path) =>
        checkComparisons(path, readFileSync(join(SOURCE_ROOT, path), "utf8")),
      );
    expect(comparisons).toEqual([]);
  });
});
