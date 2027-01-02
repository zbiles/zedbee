import type { SgNode } from "@ast-grep/napi";
import { allLoadedBindings } from "./module-loads.js";
import type { LoadedBinding, RuleContext } from "./rule-context.js";

export function createRuleContext(
  root: SgNode,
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
  const found = new Map<string, readonly SgNode[]>();
  function ofKind(...kinds: readonly string[]): readonly SgNode[] {
    const key = kinds.join();
    let nodes = found.get(key);
    if (nodes === undefined) {
      nodes = root.findAll({ rule: { any: kinds.map((kind) => ({ kind })) } });
      found.set(key, nodes);
    }
    return nodes;
  }
  let imports: readonly string[] | undefined;
  let loaded: readonly LoadedBinding[] | undefined;
  const context: RuleContext = {
    ofKind,
    nonImportBindings: new Map(),
    text,
    importStatements: () =>
      (imports ??= ofKind("import_statement").map((node) => text(node))),
    loadedBindings: () => (loaded ??= allLoadedBindings(context)),
  };
  return context;
}
