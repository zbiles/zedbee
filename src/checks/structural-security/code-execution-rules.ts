import { hasAnyBinding } from "./local-bindings.js";
import { importedCalls } from "./module-bindings.js";
import type { ContextualStructuralRule } from "./rule-context.js";
import { callCallee, namedChildren } from "./syntax-nodes.js";

export const directEval: ContextualStructuralRule = {
  id: "direct-eval",
  message: "Direct eval executes text as code in the current scope.",
  remediation: "Replace eval with a typed parser or an explicit operation map.",
  matches: (context) =>
    hasAnyBinding(context, "eval")
      ? []
      : context.nodes.filter(
          (node) =>
            node.kind() === "call_expression" &&
            context.text(callCallee(node)) === "eval",
        ),
};

export const functionConstructor: ContextualStructuralRule = {
  id: "function-constructor",
  message: "The Function constructor compiles text as executable code.",
  remediation:
    "Replace dynamic code construction with ordinary functions or a constrained interpreter.",
  matches: (context) =>
    hasAnyBinding(context, "Function")
      ? []
      : context.nodes.filter((node) => {
          const kind = node.kind();
          if (kind === "call_expression")
            return context.text(callCallee(node)) === "Function";
          return (
            kind === "new_expression" &&
            context.text(namedChildren(node)[0]) === "Function"
          );
        }),
};

export const childProcessExec: ContextualStructuralRule = {
  id: "child-process-string-exec",
  message: "child_process.exec passes a command string through a shell.",
  remediation:
    "Use execFile or spawn with a fixed executable and a separate argument array.",
  matches: (context) =>
    importedCalls(
      context,
      ["child_process", "node:child_process"],
      new Set(["exec", "execSync"]),
    ),
};

export const dynamicVm: ContextualStructuralRule = {
  id: "dynamic-vm-execution",
  message: "The Node vm API executes dynamically supplied code.",
  remediation:
    "Avoid executing untrusted text; use a constrained parser or isolate execution outside the process.",
  matches: (context) =>
    importedCalls(
      context,
      ["vm", "node:vm"],
      new Set(["runInContext", "runInNewContext", "runInThisContext"]),
    ),
};
