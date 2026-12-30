import type { SgNode } from "@ast-grep/napi";
import { hasNonImportBinding } from "./local-bindings.js";
import {
  isModuleCallee,
  moduleBindings,
  type ModuleBindings,
} from "./module-bindings.js";
import type { ContextualStructuralRule, RuleContext } from "./rule-context.js";
import {
  callArguments,
  callCallee,
  propertyName,
  propertyValue,
  staticString,
} from "./syntax-nodes.js";

export const tlsDisabled: ContextualStructuralRule = {
  id: "tls-verification-disabled",
  message: "TLS certificate verification is explicitly disabled.",
  remediation:
    "Remove rejectUnauthorized: false and use a trusted CA configuration.",
  matches: (context) =>
    context.nodes.filter(
      (node) =>
        propertyName(context, node) === "rejectUnauthorized" &&
        propertyValue(node)?.kind() === "false",
    ),
};

const CREDENTIAL_PROPERTY =
  /^(?:authorization|cookie|api[-_]?key|token|auth)$/iu;

const REQUEST = new Set(["request"]);

function isRequestOptions(
  context: RuleContext,
  node: SgNode,
  bindings: ModuleBindings,
): boolean {
  const args = node.parent();
  const call = args?.parent();
  if (args?.kind() !== "arguments" || call?.kind() !== "call_expression")
    return false;
  const callee = context.text(callCallee(call)) ?? "";
  return (
    (bindings.namespaces.has(callee) &&
      !hasNonImportBinding(context, callee)) ||
    isModuleCallee(context, callee, bindings, REQUEST)
  );
}

const EMPTY_CREDENTIAL_VALUES: ReadonlySet<string> = new Set([
  "undefined",
  "null",
  "false",
  '""',
  "''",
  "``",
  "void 0",
]);

function hasCredentialValue(context: RuleContext, node: SgNode): boolean {
  if (!CREDENTIAL_PROPERTY.test(propertyName(context, node) ?? ""))
    return false;
  const value = context.text(propertyValue(node))?.trim();
  return value !== undefined && !EMPTY_CREDENTIAL_VALUES.has(value);
}

function callHasStaticHttpUrl(context: RuleContext, node: SgNode): boolean {
  const args = node.parent();
  const call = args?.parent();
  return (
    call?.kind() === "call_expression" &&
    callArguments(call).some((argument) =>
      staticString(context, argument)?.startsWith("http://"),
    )
  );
}

export const insecureCredentialRequest: ContextualStructuralRule = {
  id: "credential-over-insecure-http",
  message: "Credentials are attached to a request using an insecure HTTP URL.",
  remediation:
    "Use HTTPS and keep credentials out of URLs and plaintext transports.",
  matches(context) {
    const bindings = moduleBindings(context, [
      "request",
      "http",
      "node:http",
      "https",
      "node:https",
    ]);
    return context.nodes.filter((node) => {
      if (
        node.kind() !== "object" ||
        !isRequestOptions(context, node, bindings)
      )
        return false;
      const descendants = [node, ...node.findAll({ rule: { kind: "pair" } })];
      const insecureUrl =
        descendants.some((candidate) => {
          const key = propertyName(context, candidate);
          return (
            (key === "url" || key === "uri" || key === "href") &&
            staticString(context, propertyValue(candidate))?.startsWith(
              "http://",
            )
          );
        }) || callHasStaticHttpUrl(context, node);
      const hasCredentials = descendants.some((candidate) =>
        hasCredentialValue(context, candidate),
      );
      return insecureUrl && hasCredentials;
    });
  },
};
