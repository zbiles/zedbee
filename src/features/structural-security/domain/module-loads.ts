import type { SgNode } from "@ast-grep/napi";
import type { LoadedBinding, RuleContext } from "./rule-context.js";
import {
  callArguments,
  callCallee,
  namedChildren,
  staticString,
} from "./syntax-nodes.js";

/** The module in `require("name")` or `await import("name")`. */
export function loadedModule(
  context: RuleContext,
  node: SgNode | null | undefined,
): string | undefined {
  if (node?.kind() === "await_expression")
    return dynamicImport(context, namedChildren(node)[0]);
  return node != null && context.text(callCallee(node)) === "require"
    ? staticString(context, callArguments(node)[0])
    : undefined;
}

function dynamicImport(
  context: RuleContext,
  node: SgNode | undefined,
): string | undefined {
  return node !== undefined && context.text(callCallee(node)) === "import"
    ? staticString(context, callArguments(node)[0])
    : undefined;
}

function destructured(
  context: RuleContext,
  pattern: SgNode,
  module: string,
): readonly LoadedBinding[] {
  return namedChildren(pattern).flatMap((entry): LoadedBinding[] => {
    if (entry.kind() === "shorthand_property_identifier_pattern") {
      const name = context.text(entry);
      return [{ local: name, module, exported: name }];
    }
    if (entry.kind() !== "pair_pattern") return [];
    const [exported, local] = namedChildren(entry);
    return local?.kind() === "identifier"
      ? [
          {
            local: context.text(local),
            module,
            exported: context.text(exported),
          },
        ]
      : [];
  });
}

/** What one declaration loads; undefined when it does not load a module. */
export function loadedBindings(
  context: RuleContext,
  node: SgNode,
): readonly LoadedBinding[] | undefined {
  if (node.kind() === "import_require_clause") {
    const [name, module] = namedChildren(node);
    const loaded = staticString(context, module);
    return name === undefined || loaded === undefined
      ? undefined
      : [{ local: context.text(name), module: loaded, exported: undefined }];
  }
  if (node.kind() !== "variable_declarator") return undefined;
  const name = node.field("name");
  const value = node.field("value");
  if (name === null) return undefined;
  const module = loadedModule(context, value);
  if (module !== undefined)
    return name.kind() === "identifier"
      ? [{ local: context.text(name), module, exported: undefined }]
      : destructured(context, name, module);
  if (value?.kind() !== "member_expression" || name.kind() !== "identifier")
    return undefined;
  const parts = namedChildren(value);
  const owner = loadedModule(context, parts[0]);
  return owner === undefined
    ? undefined
    : [
        {
          local: context.text(name),
          module: owner,
          exported: context.text(parts.at(-1)),
        },
      ];
}

/** Every name this file binds by loading a module without an ES import. */
export function allLoadedBindings(
  context: RuleContext,
): readonly LoadedBinding[] {
  // Plain JavaScript has no `import fs = require("fs")`, and the parser refuses
  // to search for a kind that a language lacks.
  return [
    ...context.ofKind("variable_declarator"),
    ...context.ofKind("import_statement").flatMap(namedChildren),
  ].flatMap((node) => loadedBindings(context, node) ?? []);
}
