import { expect, it } from "vitest";
import { ConfigError } from "../../../src/core/configuration/config-error.js";
import { CHECK_IDS } from "../../../src/core/catalog/check-ids.js";
import {
  isRepositoryOnlyKey,
  managedPolicyKeys,
} from "../../../src/core/configuration/settings-registry.js";
import { parseConfigSource } from "../../../src/core/configuration/parse-config.js";

function problemWith(settings: string): string {
  const source = `{\n  "schemaVersion": 2,\n  ${settings}\n}\n`;
  try {
    parseConfigSource(source, "/repo/.zedbeerc.jsonc");
  } catch (error) {
    if (error instanceof ConfigError)
      return error.message.replace(
        "Invalid Zedbee configuration at .zedbeerc.jsonc",
        "",
      );
    throw error;
  }
  return "accepted";
}

it.each([
  [
    "a misspelled severity",
    '"checks": {\n    "lint": "warning"\n  }',
    ':4:5 (checks.lint): expected "off", "warn", "error" or an object.',
  ],
  [
    "a misspelled severity inside a policy",
    '"checks": { "lint": { "severity": "warning" } }',
    ':3:25 (checks.lint.severity): expected "off", "warn" or "error".',
  ],
  [
    "a limit written as text",
    '"checks": { "cyclomaticComplexity": { "max": "10" } }',
    ":3:41 (checks.cyclomaticComplexity.max): expected a number.",
  ],
  [
    "a limit of zero",
    '"checks": { "cyclomaticComplexity": { "max": 0 } }',
    ":3:41 (checks.cyclomaticComplexity.max): expected a number above 0.",
  ],
  [
    "a percentage that is too large",
    '"checks": { "duplication": { "threshold": 200 } }',
    ":3:32 (checks.duplication.threshold): expected a number up to 100.",
  ],
  [
    "a misspelled rule severity",
    '"checks": { "lint": { "rules": { "eqeqeq": "warning" } } }',
    ':3:36 (checks.lint.rules.eqeqeq): expected "off", "warn", "error", 0, 1, 2 or a list.',
  ],
  [
    "an unknown profile",
    '"profile": "strict"',
    ':3:3 (profile): expected "fast", "recommended" or "thorough".',
  ],
  [
    "an exclusion without a reason",
    '"exclusions": [{ "files": ["dist/**"], "checks": ["lint"] }]',
    ":3:18 (exclusions.0.reason): this setting is required; expected text.",
  ],
  [
    "an exclusion with a misspelled name",
    '"exclusions": [{ "files": ["dist/**"], "check": ["lint"], "reason": "x" }]',
    ":3:42 (exclusions.0.check): unknown setting.",
  ],
  [
    "an exclusion written as a pattern",
    '"exclusions": ["dist/**"]',
    ":3:18 (exclusions.0): expected an object.",
  ],
  [
    "an unsupported pattern",
    '"exclusions": [{ "files": ["*.{js,ts}"], "checks": ["lint"], "reason": "x" }]',
    ":3:30 (exclusions.0.files.0): Brace patterns are not supported.",
  ],
  [
    "a duration in words",
    '"git": { "timeout": "30 seconds" }',
    ':3:12 (git.timeout): Use a whole-number duration such as "500ms", "30s", "5m" or "1h".',
  ],
  [
    "a repository setting in an override",
    '"overrides": [{ "files": ["a/**"], "checks": { "duplication": { "threshold": 9 } } }]',
    ":3:67 (overrides.0.checks.duplication.threshold): this setting applies to the whole repository, so it cannot be used in an override. Set it in the top-level checks.",
  ],
  [
    "a misspelled setting in an override",
    '"overrides": [{ "files": ["a/**"], "checks": { "deadCode": { "serverity": "off" } } }]',
    ":3:64 (overrides.0.checks.deadCode.serverity): unknown setting. Supported settings include severity, when.",
  ],
  [
    "a line break in a reason",
    '"exclusions": [{ "files": ["a/**"], "checks": ["lint"], "reason": "a\\nb" }]',
    ":3:59 (exclusions.0.reason): Use one line of text without hidden or control characters.",
  ],
])("explains %s", (_name, settings, expected) => {
  expect(problemWith(settings)).toBe(expected);
});

it("lists the names that are allowed when one is unknown", () => {
  expect(problemWith('"check": { "lint": "off" }')).toMatch(
    /^:3:3 \(check\): unknown setting\. .*\bprofile, checks, overrides\b/u,
  );
  expect(problemWith('"checks": { "typescript": "error" }')).toMatch(
    /^:3:15 \(checks\.typescript\): unknown setting\. .*\blint, types\b/u,
  );
  expect(problemWith('"checks": { "lint": { "level": "error" } }')).toMatch(
    /^:3:25 \(checks\.lint\.level\): unknown setting\. .*\bseverity\b/u,
  );
});

it("quotes a name that could change the terminal", () => {
  const problem = problemWith('"checks": { "a\\u001b[31mb": "off" }');
  expect(problem).toContain(String.raw`(checks."a\u001b[31mb")`);
  expect(problem).not.toContain("\u001b");
});

it("reads a file that starts with a byte order mark", () => {
  expect(
    parseConfigSource(
      '\uFEFF{ "schemaVersion": 2, "profile": "fast" }',
      "/repo/.zedbeerc.jsonc",
    ).profile,
  ).toBe("fast");
});

it.each(CHECK_IDS)("knows which %s settings an override refuses", (checkId) => {
  const allowed = new Set(
    managedPolicyKeys(checkId).filter((key) => {
      const problem = problemWith(
        `"overrides": [{ "files": ["a/**"], "checks": { "${checkId}": { "${key}": {} } } }]`,
      );
      return (
        !problem.includes("unknown setting") &&
        !problem.includes("whole repository")
      );
    }),
  );
  for (const key of managedPolicyKeys(checkId))
    expect(isRepositoryOnlyKey(checkId, key)).toBe(!allowed.has(key));
});
