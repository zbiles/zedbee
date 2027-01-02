import type { SgNode } from "@ast-grep/napi";
import {
  isModuleCallee,
  moduleBindings,
  type ModuleBindings,
} from "./module-bindings.js";
import type { ContextualStructuralRule, RuleContext } from "./rule-context.js";
import {
  callArguments,
  callCallee,
  namedChildren,
  staticString,
} from "./syntax-nodes.js";

const WEAK_HASH = /^(?:md5|sha-?1)$/iu;
/** `password`, `user_password` and `userPassword`, but not `passwordPage`. */
const PASSWORD_NAME = /^[\w$-]*(?:password|passwd|pwd)\d*$/iu;
/** The shell's names for the current and the previous folder. */
const FOLDER_NAME = /^(?:OLD)?PWD$/u;
const NAME_KINDS: ReadonlySet<string> = new Set([
  "identifier",
  "property_identifier",
  "string_fragment",
]);

const CREATE_HASH = new Set(["createHash"]);

function isWeakHashCall(
  context: RuleContext,
  node: SgNode,
  bindings: ModuleBindings,
): boolean {
  return (
    isModuleCallee(context, callCallee(node), bindings, CREATE_HASH) &&
    WEAK_HASH.test(staticString(context, callArguments(node)[0]) ?? "")
  );
}

/** Whether a value, or anything it is made from, is named as a password. */
function namesPassword(context: RuleContext, node: SgNode): boolean {
  if (NAME_KINDS.has(String(node.kind()))) {
    const name = context.text(node);
    return PASSWORD_NAME.test(name) && !FOLDER_NAME.test(name);
  }
  return node.children().some((child) => namesPassword(context, child));
}

export const weakPasswordHash: ContextualStructuralRule = {
  id: "weak-password-hash",
  needs: ["crypto", "createHash", "update"],
  message: "MD5 and SHA-1 are unsuitable for password hashing.",
  remediation:
    "Use a password-hashing function such as scrypt, Argon2, or bcrypt with appropriate parameters.",
  matches(context) {
    const bindings = moduleBindings(context, ["crypto", "node:crypto"]);
    return context.ofKind("call_expression").filter((node) => {
      const callee = callCallee(node);
      if (callee?.kind() !== "member_expression") return false;
      const parts = namedChildren(callee);
      if (context.text(parts.at(-1)) !== "update") return false;
      const receiver = parts[0];
      const value = callArguments(node)[0];
      return (
        receiver !== undefined &&
        value !== undefined &&
        isWeakHashCall(context, receiver, bindings) &&
        namesPassword(context, value)
      );
    });
  },
};
