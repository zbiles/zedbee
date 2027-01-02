import { PARSING_ERROR_RULE } from "../../../../core/findings/rule-names.js";
import { defined } from "../../../../shared/defined.js";
import { sha256Hex } from "../../../../shared/sha256.js";
import { normalizeRepositoryRelativePath } from "../../../../shared/repository-path.js";
import type { Observation } from "../../../../core/findings/types.js";
import { DISPLAY_TEXT_LIMITS } from "../../../../shared/display-text.js";
import type { ProjectEslintDiagnostic } from "../../contract/project/types.js";

type ProjectDiagnostic = ProjectEslintDiagnostic;

export function convertProjectEslintDiagnostic(
  input: ProjectDiagnostic,
  fullMessages: boolean,
): Observation {
  const file = normalizeRepositoryRelativePath(input.file);
  const rule = input.fatal
    ? PARSING_ERROR_RULE
    : (input.ruleId ?? "eslint/configuration");
  if (!rule || rule.length > 200 || /[\p{Cc}\p{Cf}]/u.test(rule))
    throw new TypeError("Invalid project rule identity");
  const location = {
    file,
    ...Object.fromEntries(
      (
        [
          ["startLine", input.line],
          ["startColumn", input.column],
          ["endLine", input.endLine],
          ["endColumn", input.endColumn],
        ] as const
      ).filter(
        (entry): entry is readonly [(typeof entry)[0], number] =>
          Number.isSafeInteger(entry[1]) && entry[1]! > 0,
      ),
    ),
  };
  const message = fullMessages
    ? input.message
        .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
        .replace(/(?:[A-Za-z]:[\\/]|\/)[^\s'"`<>]+/gu, "<path>")
        .slice(0, DISPLAY_TEXT_LIMITS.prose)
        .replace(/[\uD800-\uDBFF]$/u, "")
    : input.fatal
      ? "The source could not be parsed."
      : "Project ESLint reported a diagnostic.";
  return {
    check: "lint",
    rule,
    identity: JSON.stringify([rule, location]),
    severity: input.severity === 1 ? "warning" : "error",
    message,
    location,
    comparisonIdentity: input.comparisonIdentity ?? sha256Hex(input.message),
    ...defined({ amount: input.amount }),
  };
}
