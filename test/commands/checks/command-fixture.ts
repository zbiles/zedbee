import type { CommandIO } from "../../../src/commands/shared/command-io.js";
import { type ChecksCommandDependencies } from "../../../src/commands/checks/command.js";
import { CHECK_IDS } from "../../../src/configuration/schema.js";
import type { ResolvedConfig } from "../../../src/configuration/resolved-config.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";

export function terminal(): CommandIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    stdinIsTTY: false,
    stdoutIsTTY: false,
    width: 80,
    env: {},
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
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
