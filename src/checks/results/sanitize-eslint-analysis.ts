import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../catalog/supported-eslint-version.js";

export function sanitizeEslintAnalysis(
  value: import("../../findings/types.js").EslintAnalysis,
): import("../../findings/types.js").EslintAnalysis {
  if (
    !value ||
    (value.messageNotice !== undefined &&
      value.messageNotice !== "permission-required") ||
    (value.excludedFiles !== undefined &&
      (!Number.isSafeInteger(value.excludedFiles) ||
        value.excludedFiles < 0)) ||
    value.version !== SUPPORTED_PROJECT_ESLINT_VERSION ||
    !Number.isSafeInteger(value.checkedFiles) ||
    value.checkedFiles < 0 ||
    !Number.isSafeInteger(value.ignoredFiles) ||
    value.ignoredFiles < 0 ||
    !["compared", "new-coverage"].includes(value.baseline) ||
    !["redacted", "full"].includes(value.messages)
  )
    throw new TypeError("Invalid project ESLint coverage");
  return {
    ...(value.messageNotice === undefined
      ? {}
      : { messageNotice: value.messageNotice }),
    ...(value.excludedFiles === undefined
      ? {}
      : { excludedFiles: value.excludedFiles }),
    version: value.version,
    checkedFiles: value.checkedFiles,
    ignoredFiles: value.ignoredFiles,
    baseline: value.baseline,
    messages: value.messages,
  };
}
