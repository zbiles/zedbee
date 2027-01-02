import { extname } from "node:path";
import { Lang, type SgNode } from "@ast-grep/napi";
import type {
  Observation,
  SourceLocation,
} from "../../../core/findings/types.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { structuralSecurityIdentity } from "./fingerprint.js";
import { parseStructuralSource } from "./parser.js";
import { createRuleContext } from "./create-rule-context.js";
import { contextualRules } from "./rules.js";

function languageFor(file: string): Lang {
  switch (extname(file).toLowerCase()) {
    case ".jsx":
    case ".tsx":
      return Lang.Tsx;
    case ".ts":
    case ".mts":
    case ".cts":
      return Lang.TypeScript;
    case ".js":
    case ".mjs":
    case ".cjs":
      return Lang.JavaScript;
    default:
      throw new Error("Structural security analysis failed.");
  }
}

function location(file: string, node: SgNode): SourceLocation {
  const range = node.range();
  return {
    file,
    startLine: range.start.line + 1,
    startColumn: range.start.column + 1,
    endLine: range.end.line + 1,
    endColumn: range.end.column + 1,
  };
}

export function collectStructuralSecurityObservations(
  file: string,
  source: string,
): readonly Observation[] {
  const normalizedFile = normalizeRepositoryRelativePath(file);
  const { root, normalized } = parseStructuralSource(
    languageFor(normalizedFile),
    normalizedFile,
    source,
  );
  const context = createRuleContext(root, normalized ? source : undefined);
  const rules = contextualRules.filter(({ needs }) =>
    needs.every((text) => source.includes(text)),
  );
  const observations = rules.flatMap((rule) =>
    rule.matches(context).map((match): Observation => {
      const normalizedLocation = location(normalizedFile, match);
      return {
        check: "structuralSecurity",
        rule: rule.id,
        identity: structuralSecurityIdentity(rule.id, normalizedLocation),
        severity: "error",
        message: rule.message,
        remediation: rule.remediation,
        location: normalizedLocation,
      };
    }),
  );
  return Object.freeze(
    observations.sort((left, right) =>
      compareCodeUnits(left.identity, right.identity),
    ),
  );
}
