import type { SgNode } from "@ast-grep/napi";
import type { RuleContext } from "./rule-context.js";

export function namedChildren(node: SgNode): readonly SgNode[] {
  return node.children().filter((child) => child.isNamed());
}

export function callCallee(node: SgNode): SgNode | undefined {
  return node.kind() === "call_expression" ? namedChildren(node)[0] : undefined;
}

export function callArguments(node: SgNode): readonly SgNode[] {
  const args = namedChildren(node).find(
    (child) => child.kind() === "arguments",
  );
  return args === undefined ? [] : namedChildren(args);
}

export function propertyName(
  context: RuleContext,
  node: SgNode,
): string | undefined {
  const children = namedChildren(node);
  if (node.kind() !== "pair" || children.length < 2) return undefined;
  return context.text(children[0])?.replace(/^['"]|['"]$/gu, "");
}

export function propertyValue(node: SgNode): SgNode | undefined {
  return node.kind() === "pair" ? namedChildren(node)[1] : undefined;
}

export function staticString(
  context: RuleContext,
  node: SgNode | undefined,
): string | undefined {
  if (node?.kind() !== "string") return undefined;
  const text = context.text(node)!;
  return text.length >= 2 ? text.slice(1, -1) : undefined;
}
