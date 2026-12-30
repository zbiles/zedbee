import type { SgNode } from "@ast-grep/napi";
import { parseImportClause } from "./import-clause.js";
import { hasNonImportBinding } from "./local-bindings.js";
import type { RuleContext } from "./rule-context.js";
import { callCallee } from "./syntax-nodes.js";

function addRequireBindings(
  text: string,
  requirePattern: RegExp,
  namespaces: Set<string>,
  named: Map<string, string>,
): void {
  if (!requirePattern.test(text)) return;

  // A binding only counts when the declaration itself names it before the
  // require; an arrow wrapping a nested require must not bind its outer name.
  const namespacePattern = new RegExp(
    `^(?:const|let|var)\\s+([\\p{ID_Start}_$][\\p{ID_Continue}$]*)\\s*=\\s*${requirePattern.source}`,
    "u",
  );
  const destructurePattern = new RegExp(
    `^(?:const|let|var)\\s+\\{([^}]*)\\}\\s*=\\s*${requirePattern.source}`,
    "u",
  );
  const namespace = text.match(namespacePattern)?.[1];
  if (namespace !== undefined) namespaces.add(namespace);

  const specifiers = text.match(destructurePattern)?.[1];
  for (const specifier of specifiers?.split(",") ?? []) {
    const match = specifier
      .trim()
      .match(
        /^([\p{ID_Start}_$][\p{ID_Continue}$]*)(?:\s*:\s*([\p{ID_Start}_$][\p{ID_Continue}$]*))?$/u,
      );
    if (match?.[1] !== undefined) named.set(match[2] ?? match[1], match[1]);
  }
}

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
  readonly namespaces: ReadonlySet<string>;
  /** Exported names by the local name bound to them. */
  readonly named: ReadonlyMap<string, string>;
}

export function moduleBindings(
  context: RuleContext,
  moduleNames: readonly string[],
): ModuleBindings {
  const namespaces = new Set<string>();
  const named = new Map<string, string>();
  const modulePattern = moduleNames
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join("|");
  const importPattern = new RegExp(`from\\s*['"](?:${modulePattern})['"]`, "u");
  const requirePattern = new RegExp(
    `require\\(\\s*['"](?:${modulePattern})['"]\\s*\\)`,
    "u",
  );
  for (const source of context.bindingSources()) {
    if (source.kind === "import") {
      addImportBindings(source.text, importPattern, namespaces, named);
      continue;
    }
    addRequireBindings(source.text, requirePattern, namespaces, named);
  }
  return { namespaces, named };
}

export function isModuleCallee(
  context: RuleContext,
  callee: string,
  bindings: ModuleBindings,
  methods: ReadonlySet<string>,
): boolean {
  const direct = bindings.named.get(callee);
  if (
    direct !== undefined &&
    methods.has(direct) &&
    !hasNonImportBinding(context, callee)
  )
    return true;
  const member = callee.match(
    /^([\p{ID_Start}_$][\p{ID_Continue}$]*)\.([\p{ID_Start}_$][\p{ID_Continue}$]*)$/u,
  );
  return (
    member?.[1] !== undefined &&
    bindings.namespaces.has(member[1]) &&
    !hasNonImportBinding(context, member[1]) &&
    methods.has(member[2] ?? "")
  );
}

export function importedCalls(
  context: RuleContext,
  modules: readonly string[],
  methods: ReadonlySet<string>,
): readonly SgNode[] {
  const bindings = moduleBindings(context, modules);
  return context.nodes.filter((node) => {
    const callee = context.text(callCallee(node));
    if (callee === undefined) return false;
    return isModuleCallee(context, callee, bindings, methods);
  });
}
