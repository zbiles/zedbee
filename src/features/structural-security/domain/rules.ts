import type { SgNode, SgRoot } from "@ast-grep/napi";
import {
  childProcessExec,
  directEval,
  dynamicVm,
  functionConstructor,
} from "./code-execution-rules.js";
import {
  insecureCredentialRequest,
  tlsDisabled,
} from "./insecure-transport-rules.js";
import { structuralNodes } from "./parser.js";
import { createRuleContext } from "./create-rule-context.js";
import type { ContextualStructuralRule } from "./rule-context.js";
import { weakPasswordHash } from "./weak-password-hash.js";

interface StructuralRule {
  readonly id: string;
  readonly message: string;
  readonly remediation: string;
  matches(root: SgRoot): readonly SgNode[];
}

export const contextualRules: readonly ContextualStructuralRule[] =
  Object.freeze([
    directEval,
    functionConstructor,
    childProcessExec,
    dynamicVm,
    tlsDisabled,
    weakPasswordHash,
    insecureCredentialRequest,
  ]);

// Standalone rule calls get fresh state, even if a caller reuses a root wrapper.
// The collector instead shares one context for its immutable parsed source.
export const structuralRules: readonly StructuralRule[] = Object.freeze(
  contextualRules.map((rule) => ({
    ...rule,
    matches: (root: SgRoot) =>
      rule.matches(createRuleContext(structuralNodes(root))),
  })),
);
