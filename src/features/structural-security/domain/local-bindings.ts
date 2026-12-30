import type { SgNode } from "@ast-grep/napi";
import { importLocalNames } from "./import-clause.js";
import type { RuleContext } from "./rule-context.js";
import { namedChildren } from "./syntax-nodes.js";

function identifierNames(
  context: RuleContext,
  node: SgNode,
): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (candidate: SgNode): void => {
    if (candidate.kind() === "identifier") names.add(context.text(candidate)!);
    for (const child of candidate.children()) visit(child);
  };
  visit(node);
  return names;
}

export function hasNonImportBinding(
  context: RuleContext,
  name: string,
): boolean {
  const cached = context.nonImportBindings.get(name);
  if (cached !== undefined) return cached;
  const result = context.nodes.some((node) => {
    const kind = node.kind();
    if (kind === "formal_parameters")
      return identifierNames(context, node).has(name);
    if (kind === "arrow_function") {
      const parameter = namedChildren(node)[0];
      return (
        parameter?.kind() === "identifier" && context.text(parameter) === name
      );
    }
    if (kind === "variable_declarator") {
      const binding = namedChildren(node)[0];
      return (
        binding !== undefined && identifierNames(context, binding).has(name)
      );
    }
    if (
      kind === "function_declaration" ||
      kind === "function_expression" ||
      kind === "generator_function_declaration" ||
      kind === "generator_function" ||
      kind === "class_declaration" ||
      kind === "class"
    ) {
      return namedChildren(node).some(
        (child) =>
          child.kind() === "identifier" && context.text(child) === name,
      );
    }
    if (kind === "catch_clause") {
      const binding = namedChildren(node).find(
        (child) => child.kind() !== "statement_block",
      );
      return (
        binding !== undefined && identifierNames(context, binding).has(name)
      );
    }
    return false;
  });
  context.nonImportBindings.set(name, result);
  return result;
}

export function hasAnyBinding(context: RuleContext, name: string): boolean {
  return (
    hasNonImportBinding(context, name) ||
    context
      .bindingSources()
      .some(
        (source) =>
          source.kind === "import" && importLocalNames(source.text).has(name),
      )
  );
}
