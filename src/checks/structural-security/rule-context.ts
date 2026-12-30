import type { SgNode } from "@ast-grep/napi";

export interface BindingSource {
  readonly kind: "import" | "declaration";
  readonly text: string;
}

export interface RuleContext {
  readonly nodes: readonly SgNode[];
  text(node: SgNode | undefined): string | undefined;
  bindingSources(): readonly BindingSource[];
  readonly nonImportBindings: Map<string, boolean>;
}

/** A structural rule evaluated against one shared, parsed source. */
export interface ContextualStructuralRule {
  readonly id: string;
  readonly message: string;
  readonly remediation: string;
  matches(context: RuleContext): readonly SgNode[];
}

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
  let sources: readonly BindingSource[] | undefined;
  return {
    nodes,
    nonImportBindings: new Map(),
    text,
    bindingSources() {
      sources ??= nodes.flatMap((node): BindingSource[] => {
        const kind = node.kind();
        if (kind === "import_statement")
          return [{ kind: "import", text: text(node) }];
        if (kind === "lexical_declaration" || kind === "variable_declaration")
          return [{ kind: "declaration", text: text(node) }];
        return [];
      });
      return sources;
    },
  };
}
