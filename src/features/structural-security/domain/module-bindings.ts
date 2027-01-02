import { escapeRegExp } from "../../../shared/escape-regexp.js";
import type { SgNode } from "@ast-grep/napi";
import { parseImportClause } from "./import-clause.js";
import { hasNonImportBinding } from "./local-bindings.js";
import { loadedModule } from "./module-loads.js";
import type { RuleContext } from "./rule-context.js";
import { callCallee, namedChildren } from "./syntax-nodes.js";

function addImportBindings(
  text: string,
  importPattern: RegExp,
  namespaces: Set<string>,
  named: Map<string, string>,
): void {
  if (!importPattern.test(text)) return;
  const clause = parseImportClause(text);
  if (clause.namespace !== undefined) namespaces.add(clause.namespace);
  if (clause.defaultImport !== undefined) namespaces.add(clause.defaultImport);
  for (const { imported, local } of clause.specifiers)
    named.set(local, imported);
}

/** Local names through which a source can reach a module. */
export interface ModuleBindings {
  readonly modules: readonly string[];
  readonly namespaces: ReadonlySet<string>;
  /** Exported names by the local name bound to them. */
  readonly named: ReadonlyMap<string, string>;
}

export function moduleBindings(
  context: RuleContext,
  modules: readonly string[],
): ModuleBindings {
  const namespaces = new Set<string>();
  const named = new Map<string, string>();
  const modulePattern = modules.map(escapeRegExp).join("|");
  const importPattern = new RegExp(`from\\s*['"](?:${modulePattern})['"]`, "u");
  for (const text of context.importStatements())
    addImportBindings(text, importPattern, namespaces, named);
  const loaded = context.loadedBindings();
  for (const { local, module, exported } of loaded) {
    if (!modules.includes(module)) continue;
    if (exported === undefined) namespaces.add(local);
    else named.set(local, exported);
  }
  // Another scope can load something else under the same name.
  for (const { local, module } of loaded) {
    if (modules.includes(module)) continue;
    namespaces.delete(local);
    named.delete(local);
  }
  return { modules, namespaces, named };
}

/** Whether the name is the module itself everywhere in this file. */
export function isModuleName(
  context: RuleContext,
  name: string,
  bindings: ModuleBindings,
): boolean {
  return bindings.namespaces.has(name) && !hasNonImportBinding(context, name);
}

export function isModuleCallee(
  context: RuleContext,
  callee: SgNode | undefined,
  bindings: ModuleBindings,
  methods: ReadonlySet<string>,
): boolean {
  if (callee?.kind() === "identifier") {
    const name = context.text(callee);
    return (
      methods.has(bindings.named.get(name) ?? "") &&
      !hasNonImportBinding(context, name)
    );
  }
  if (callee?.kind() !== "member_expression") return false;
  const parts = namedChildren(callee);
  const owner = parts[0];
  if (!methods.has(context.text(parts.at(-1)) ?? "")) return false;
  return owner?.kind() === "identifier"
    ? isModuleName(context, context.text(owner), bindings)
    : bindings.modules.includes(loadedModule(context, owner) ?? "");
}

export function importedCalls(
  context: RuleContext,
  modules: readonly string[],
  methods: ReadonlySet<string>,
): readonly SgNode[] {
  const bindings = moduleBindings(context, modules);
  return context
    .ofKind("call_expression")
    .filter((node) =>
      isModuleCallee(context, callCallee(node), bindings, methods),
    );
}
