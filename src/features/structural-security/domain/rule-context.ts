import type { SgNode } from "@ast-grep/napi";

/** A local name bound by loading a module other than with an ES import. */
export interface LoadedBinding {
  readonly local: string;
  readonly module: string;
  /** The export it names; undefined for the module itself. */
  readonly exported: string | undefined;
}

export interface RuleContext {
  /** Every node of these kinds, in source order. */
  ofKind(...kinds: readonly string[]): readonly SgNode[];
  text(node: SgNode): string;
  text(node: SgNode | undefined): string | undefined;
  /** The text of each `import` statement. */
  importStatements(): readonly string[];
  /** Every name bound by `require` or a dynamic import. */
  loadedBindings(): readonly LoadedBinding[];
  readonly nonImportBindings: Map<string, boolean>;
}

/** A structural rule evaluated against one shared, parsed source. */
export interface ContextualStructuralRule {
  readonly id: string;
  readonly message: string;
  readonly remediation: string;
  /** Text that every match has in its file. Without it, the rule is skipped. */
  readonly needs: readonly string[];
  matches(context: RuleContext): readonly SgNode[];
}
