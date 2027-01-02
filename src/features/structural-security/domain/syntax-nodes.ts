import type { SgNode } from "@ast-grep/napi";
import type { RuleContext } from "./rule-context.js";

/** The parts of a node that mean something, without its comments. */
export function namedChildren(node: SgNode): readonly SgNode[] {
  return node
    .children()
    .filter((child) => child.isNamed() && child.kind() !== "comment");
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

/** The text of a string or of a template that inserts nothing. */
export function staticString(
  context: RuleContext,
  node: SgNode | undefined,
): string | undefined {
  if (
    node?.kind() === "template_string" &&
    namedChildren(node).some((part) => part.kind() === "template_substitution")
  )
    return undefined;
  return leadingText(context, node);
}

/** The text of a string or template, up to the first value it inserts. */
export function leadingText(
  context: RuleContext,
  node: SgNode | undefined,
): string | undefined {
  const kind = node?.kind();
  if (node === undefined || (kind !== "string" && kind !== "template_string"))
    return undefined;
  const text = context.text(node).slice(1, -1);
  return kind === "string" ? text : text.split("${", 1)[0];
}
