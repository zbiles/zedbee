import type { SgNode } from "@ast-grep/napi";
import {
  isModuleCallee,
  moduleBindings,
  type ModuleBindings,
} from "./module-bindings.js";
import type { ContextualStructuralRule, RuleContext } from "./rule-context.js";
import { callArguments, callCallee, namedChildren } from "./syntax-nodes.js";

const PASSWORD_VALUE = /\b(?:password|passwd|pwd)\b/iu;
const WEAK_HASH = /^(?:['"])(?:md5|sha-?1)(?:['"])$/iu;

const CREATE_HASH = new Set(["createHash"]);

function isWeakHashCall(
  context: RuleContext,
  node: SgNode,
  bindings: ModuleBindings,
): boolean {
  const callee = context.text(callCallee(node));
  return (
    callee !== undefined &&
    isModuleCallee(context, callee, bindings, CREATE_HASH) &&
    WEAK_HASH.test(context.text(callArguments(node)[0]) ?? "")
  );
}

export const weakPasswordHash: ContextualStructuralRule = {
  id: "weak-password-hash",
  message: "MD5 and SHA-1 are unsuitable for password hashing.",
  remediation:
    "Use a password-hashing function such as scrypt, Argon2, or bcrypt with appropriate parameters.",
  matches(context) {
    const bindings = moduleBindings(context, ["crypto", "node:crypto"]);
    return context.nodes.filter((node) => {
      if (node.kind() !== "call_expression") return false;
      const callee = callCallee(node);
      if (callee?.kind() !== "member_expression") return false;
      const parts = namedChildren(callee);
      if (context.text(parts.at(-1)) !== "update") return false;
      const receiver = parts[0];
      return (
        receiver !== undefined &&
        isWeakHashCall(context, receiver, bindings) &&
        PASSWORD_VALUE.test(context.text(callArguments(node)[0]) ?? "")
      );
    });
  },
};
