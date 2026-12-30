import type { ChecksCommandDependencies } from "../../../../src/features/check-catalog/domain/contract.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import {
  captureCommandIO,
  type CapturedCommandIO,
} from "../../../helpers/command-io.js";

export function terminal(): CapturedCommandIO {
  return captureCommandIO();
}

export const dependencies: ChecksCommandDependencies = {
  resolveRepositoryRoot: async () => "/repo",
  loadConfig: async () =>
    resolveConfig({
      schemaVersion: 2,
      profile: "thorough",
      checks: {
        formatting: { settings: { printWidth: 100 } },
        lint: { rules: { "no-console": "warn", eqeqeq: "error" } },
      },
      overrides: [
        {
          files: ["test/**"],
          checks: {
            formatting: { settings: { tabWidth: 4 } },
            lint: { rules: { "no-debugger": "error" } },
          },
        },
      ],
    }),
  inspectChecks: async () =>
    new Map(
      CHECK_IDS.map((id) => [
        id,
        {
          applicable: id !== "reactAccessibility",
          targets: id === "types" ? ["packages/api"] : ["."],
          executionClass:
            id === "vulnerabilities" ? "network" : "project-analysis",
        },
      ]),
    ),
};

export const formattingSettingLabels = [
  "printWidth",
  "tabWidth",
  "useTabs",
  "semi",
  "singleQuote",
  "quoteProps",
  "jsxSingleQuote",
  "trailingComma",
  "bracketSpacing",
  "bracketSameLine",
  "arrowParens",
  "proseWrap",
  "endOfLine",
  "singleAttributePerLine",
] as const;

export function configuredDependencies(
  config: ResolvedConfig,
): ChecksCommandDependencies {
  return {
    ...dependencies,
    loadConfig: async () => config,
    inspectChecks: async () =>
      new Map(
        CHECK_IDS.map((id) => [
          id,
          {
            applicable: true,
            targets: ["."],
            executionClass: "project-analysis",
          },
        ]),
      ),
  };
}

export function configWithMutableLintRule(
  repositoryRule: unknown[],
  overrideRule: unknown[],
): ResolvedConfig {
  const base = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    ...base,
    checks: {
      ...base.checks,
      lint: {
        ...base.checks.lint,
        rules: { "no-restricted-syntax": repositoryRule },
      },
    },
    overrides: [
      {
        files: ["test/**"],
        checks: {
          lint: {
            rules: { "no-alert": overrideRule },
          },
        },
        configurationOrigins: base.configurationOrigins,
      },
    ],
    configurationOrigins: {
      ...base.configurationOrigins,
      lint: {
        "rules.no-restricted-syntax": { kind: "repository" },
      },
    },
  } as unknown as ResolvedConfig;
}
