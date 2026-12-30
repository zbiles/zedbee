import { recordDiagnosticDetail } from "../results/diagnostic-capture.js";
import type { Linter } from "eslint";
import { createHash } from "node:crypto";
import type {
  Observation,
  Severity,
  SourceLocation,
} from "../../findings/types.js";
import { managedAutomaticFixFor } from "../../findings/attribution/fingerprint.js";
import { DISPLAY_TEXT_LIMITS } from "../../shared/display-text.js";
import { managedRuleInventory } from "../../configuration/checks/eslint-rules.js";
import {
  isConfigurableRuleCheckId,
  type ConfigurableRuleCheckId,
} from "../../configuration/settings-registry.js";

// Package-owned rule metadata only; no repository input enters this cache.
const templatesByRule = new Map<string, Readonly<Record<string, string>>>();

function ruleTemplates(
  check: ConfigurableRuleCheckId,
  rule: string,
): Readonly<Record<string, string>> {
  const key = `${check}\u0000${rule}`;
  const cached = templatesByRule.get(key);
  if (cached !== undefined) return cached;
  const metadata = managedRuleInventory(check).get(rule)?.meta;
  const templates = Object.freeze(
    Object.fromEntries(
      Object.entries(metadata?.messages ?? {}).map(([id, template]) => [
        id,
        template.replace(/\{\{[^{}]+\}\}/gu, "[source]"),
      ]),
    ),
  );
  templatesByRule.set(key, templates);
  return templates;
}

/** Only managed package metadata may supply source-free diagnostic prose. */
export function eslintDiagnosticMessage(
  rule: string,
  check: string,
  message?: string,
  messageId?: string,
): string {
  if (rule === "eslint/parsing-error") return "The source could not be parsed.";
  if (!isConfigurableRuleCheckId(check))
    return "The analyzer reported a diagnostic.";
  try {
    const metadata = managedRuleInventory(check).get(rule)?.meta;
    const templates = ruleTemplates(check, rule);
    if (messageId !== undefined && Object.hasOwn(templates, messageId))
      return templates[messageId]!;
    if (message !== undefined && Object.values(templates).includes(message))
      return message;
    return metadata?.docs?.description ?? "The analyzer reported a diagnostic.";
  } catch {
    return "The analyzer reported a diagnostic.";
  }
}

const TRUNCATION_MARKER = "... [truncated]";
const UNSAFE_DISPLAY_CHARACTER = /[\p{Cc}\p{Cf}\u2028\u2029]+/gu;

function positiveInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) > 0
    ? (value as number)
    : undefined;
}

function sanitizeMessage(message: string, snapshotRoot: string): string {
  const redacted = message
    .split(snapshotRoot)
    .join("<snapshot>")
    .replaceAll("\\", "/")
    .replace(/(^|[\s("'`])(?:[A-Za-z]:\/|\/)[^\s'"`<>]+/gu, "$1<path>");
  const [summary = ""] = redacted.split(/\r?\n\s*\r?\n/u, 1);
  const safe = summary
    .replaceAll(UNSAFE_DISPLAY_CHARACTER, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (safe.length <= DISPLAY_TEXT_LIMITS.prose) return safe;
  let prefix = safe.slice(
    0,
    DISPLAY_TEXT_LIMITS.prose - TRUNCATION_MARKER.length,
  );
  if (/[\uD800-\uDBFF]$/u.test(prefix)) prefix = prefix.slice(0, -1);
  return `${prefix}${TRUNCATION_MARKER}`;
}

function location(file: string, message: Linter.LintMessage): SourceLocation {
  const startLine = positiveInteger(message.line);
  const startColumn = positiveInteger(message.column);
  const endLine = positiveInteger(message.endLine);
  const endColumn = positiveInteger(message.endColumn);
  return {
    file,
    ...(startLine === undefined ? {} : { startLine }),
    ...(startColumn === undefined ? {} : { startColumn }),
    ...(endLine === undefined ? {} : { endLine }),
    ...(endColumn === undefined ? {} : { endColumn }),
  };
}

function identity(rule: string, value: SourceLocation): string {
  const range = [
    value.startLine,
    value.startColumn,
    value.endLine,
    value.endColumn,
  ].filter((part): part is number => part !== undefined);
  return `${rule}:${value.file}${range.length === 0 ? "" : `:${range.join(":")}`}`;
}

export function convertEslintMessage(
  repositoryPath: string,
  message: Linter.LintMessage,
  snapshotRoot: string,
  check = "lint",
): Observation {
  const rule = message.fatal
    ? "eslint/parsing-error"
    : (message.ruleId ?? "eslint/unknown");
  const severity: Severity = message.severity === 1 ? "warning" : "error";
  const normalizedLocation = location(repositoryPath, message);
  const automaticFix =
    message.fix === undefined ? undefined : managedAutomaticFixFor(check);
  const observation: Observation = {
    check,
    rule,
    identity: identity(rule, normalizedLocation),
    ...(check === "lint" ||
    (check === "reactCorrectness" && rule === "react/no-unescaped-entities")
      ? {
          comparisonIdentity: createHash("sha256")
            .update(
              check === "lint"
                ? sanitizeMessage(message.message, snapshotRoot)
                : message.message,
            )
            .digest("hex"),
        }
      : {}),
    severity,
    message: sanitizeMessage(
      eslintDiagnosticMessage(rule, check, message.message, message.messageId),
      snapshotRoot,
    ),
    location: normalizedLocation,
    ...(automaticFix === undefined ? {} : { automaticFix }),
  };
  recordDiagnosticDetail(observation, message.message, snapshotRoot);
  return observation;
}
