import type { SgNode } from "@ast-grep/napi";
import {
  isModuleCallee,
  isModuleName,
  moduleBindings,
  type ModuleBindings,
} from "./module-bindings.js";
import type { ContextualStructuralRule, RuleContext } from "./rule-context.js";
import {
  callArguments,
  callCallee,
  leadingText,
  propertyName,
  propertyValue,
} from "./syntax-nodes.js";

export const tlsDisabled: ContextualStructuralRule = {
  id: "tls-verification-disabled",
  needs: ["rejectUnauthorized"],
  message: "TLS certificate verification is explicitly disabled.",
  remediation:
    "Remove rejectUnauthorized: false and use a trusted CA configuration.",
  matches: (context) =>
    context
      .ofKind("pair")
      .filter(
        (node) =>
          propertyName(context, node) === "rejectUnauthorized" &&
          propertyValue(node)?.kind() === "false",
      ),
};

const CREDENTIAL_PROPERTY =
  /^(?:authorization|cookie|api[-_]?key|token|auth)$/iu;

const REQUEST = new Set(["request", "get", "post", "put", "patch", "delete"]);

const THIS_COMPUTER =
  /^(?:(?:[^/]*\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1\])$/iu;

/** Whether a URL sends plain text to another computer. */
function isInsecureUrl(context: RuleContext, node: SgNode | undefined) {
  const url = leadingText(context, node);
  const host = /^http:\/\/(?:[^/?#]*@)?(\[[^\]]*\]|[^/?#:]+)/u.exec(
    url ?? "",
  )?.[1];
  return host !== undefined && !THIS_COMPUTER.test(host);
}

function isRequestOptions(
  context: RuleContext,
  node: SgNode,
  bindings: ModuleBindings,
): boolean {
  const args = node.parent();
  const call = args?.parent();
  if (args?.kind() !== "arguments" || call?.kind() !== "call_expression")
    return false;
  const callee = callCallee(call);
  return (
    isModuleName(context, context.text(callee) ?? "", bindings) ||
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

function callHasInsecureUrl(context: RuleContext, node: SgNode): boolean {
  const args = node.parent();
  const call = args?.parent();
  return (
    call?.kind() === "call_expression" &&
    callArguments(call).some((argument) => isInsecureUrl(context, argument))
  );
}

export const insecureCredentialRequest: ContextualStructuralRule = {
  id: "credential-over-insecure-http",
  needs: ["http://"],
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
    return context.ofKind("object").filter((node) => {
      if (!isRequestOptions(context, node, bindings)) return false;
      const descendants = [node, ...node.findAll({ rule: { kind: "pair" } })];
      const insecureUrl =
        descendants.some((candidate) => {
          const key = propertyName(context, candidate);
          return (
            (key === "url" || key === "uri" || key === "href") &&
            isInsecureUrl(context, propertyValue(candidate))
          );
        }) || callHasInsecureUrl(context, node);
      const hasCredentials = descendants.some((candidate) =>
        hasCredentialValue(context, candidate),
      );
      return insecureUrl && hasCredentials;
    });
  },
};
