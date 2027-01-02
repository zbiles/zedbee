import { expect, it } from "vitest";
import {
  EarlierConfigurationError,
  projectEslintIncomplete,
} from "#src/features/lint/domain/project/incomplete.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintFailureCode,
} from "#src/features/lint/contract/project/types.js";

const advice = (error: unknown) => projectEslintIncomplete(error).remediation;

it.each<[ProjectEslintFailureCode, string]>([
  ["PROJECT_ESLINT_TRUST_REQUIRED", "init --lint project --trust eslint."],
  ["PROJECT_ESLINT_MESSAGES_TRUST_REQUIRED", "--trust eslint,eslint-messages"],
  ["PROJECT_ESLINT_INSTALL_MISSING", "npm install"],
  ["PROJECT_ESLINT_INSTALL_INCONSISTENT", "package-lock.json"],
  ["PROJECT_ESLINT_VERSION_UNSUPPORTED", "eslint@9.39.5"],
  ["PROJECT_ESLINT_CONFIG_UNSUPPORTED", "eslint.config.js"],
  ["PROJECT_ESLINT_CONFIG_INVALID", "npx eslint ."],
  ["PROJECT_ESLINT_TIMEOUT", "npx eslint . --stats"],
  ["PROJECT_ESLINT_WORKER_FAILED", "zedbee doctor"],
])("says what to do about %s", (code, expected) => {
  expect(advice(new ProjectEslintFailureError(code))).toContain(expected);
});

it("says what to do when only the earlier configuration fails", () => {
  const failure = projectEslintIncomplete(new EarlierConfigurationError());
  expect(failure.code).toBe("PROJECT_ESLINT_CONFIG_INVALID");
  expect(failure.message).toContain("from before this change");
  expect(failure.remediation).toContain("in a later commit");
});

it("never shows an unexpected error, which could contain source", () => {
  const failure = projectEslintIncomplete(new Error("PRIVATE SOURCE"));
  expect(`${failure.message} ${failure.remediation}`).not.toContain("PRIVATE");
  expect(failure.remediation).toContain("zedbee doctor");
});
