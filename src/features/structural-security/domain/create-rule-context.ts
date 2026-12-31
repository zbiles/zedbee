import type { SgNode } from "@ast-grep/napi";
import { loadedBindings } from "./module-loads.js";
import type { LoadedBinding, RuleContext } from "./rule-context.js";

export function createRuleContext(
  nodes: readonly SgNode[],
  original?: string,
): RuleContext {
  function text(node: SgNode): string;
  function text(node: SgNode | undefined): string | undefined;
  function text(node: SgNode | undefined): string | undefined {
    if (node === undefined) return undefined;
    if (original === undefined) return node.text();
    const { start, end } = node.range();
    return original.slice(start.index, end.index);
  }
  let imports: readonly string[] | undefined;
  let loaded: readonly LoadedBinding[] | undefined;
  const context: RuleContext = {
    nodes,
    nonImportBindings: new Map(),
    text,
    importStatements: () =>
      (imports ??= nodes
        .filter((node) => node.kind() === "import_statement")
        .map((node) => text(node))),
    loadedBindings: () =>
      (loaded ??= nodes.flatMap((node) => loadedBindings(context, node) ?? [])),
  };
  return context;
}
