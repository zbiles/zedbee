import { parse, type ParseError, printParseErrorCode } from "jsonc-parser";
import { basename } from "node:path";
import { isCheckId } from "../catalog/check-ids.js";
import { ConfigError } from "./config-error.js";
import { configFileSchema, type ConfigFile } from "./schema.js";
import type { CheckId } from "../catalog/check-ids.js";
import type { ResolvedConfig } from "./resolved-config.js";
import { managedPolicyKeys, managedSettingKeys } from "./settings-registry.js";
import { isOutdatedConfig } from "./upgrade-config.js";
import { resolveConfig } from "./profiles.js";

function lineAndColumn(
  source: string,
  offset: number,
): { line: number; column: number } {
  const before = source.slice(0, offset);
  const lines = before.split("\n");
  return {
    line: lines.length,
    column: (lines.at(-1)?.length ?? 0) + 1,
  };
}

function invalidJsonc(
  configPath: string,
  source: string,
  error: ParseError,
): ConfigError {
  const location = lineAndColumn(source, error.offset);
  return new ConfigError(
    "CONFIG_INVALID",
    `Invalid Zedbee configuration at ${basename(configPath)}:${location.line}:${location.column} (${printParseErrorCode(error.error)}).`,
    configPath,
    location,
  );
}

type ValidationIssue = {
  readonly code?: string;
  readonly path: readonly (string | number)[];
  readonly keys?: readonly string[];
  readonly errors?: readonly (readonly ValidationIssue[])[];
  readonly unionErrors?: readonly {
    readonly issues: readonly ValidationIssue[];
  }[];
};

function flattenIssues(issue: ValidationIssue): ValidationIssue[] {
  return [
    issue,
    ...(issue.errors ?? []).flatMap((issues) => issues.flatMap(flattenIssues)),
    ...(issue.unionErrors ?? []).flatMap((error) =>
      error.issues.flatMap(flattenIssues),
    ),
  ];
}

function issuePath(issue: ValidationIssue): string {
  const path = [...issue.path];
  if (issue.code === "unrecognized_keys" && issue.keys?.[0] !== undefined) {
    path.push(issue.keys[0]);
  }
  return path.length === 0 ? "root" : path.map(String).join(".");
}

function policyFields(checkId: CheckId): readonly string[] {
  return managedPolicyKeys(checkId);
}

function settingFields(checkId: CheckId): readonly string[] {
  return managedSettingKeys(checkId);
}

function checkPath(
  path: string,
): { checkId: CheckId; tail: string[] } | undefined {
  const parts = path.split(".");
  const checksIndex = parts.lastIndexOf("checks");
  const checkId = parts[checksIndex + 1];
  if (checksIndex < 0 || checkId === undefined || !isCheckId(checkId)) {
    return undefined;
  }
  return {
    checkId,
    tail: parts.slice(checksIndex + 2),
  };
}

function supportedNames(path: string): readonly string[] {
  const parsed = checkPath(path);
  if (parsed === undefined || parsed.tail.length === 0) return [];
  if (parsed.tail[0] === "settings") {
    return parsed.tail.length > 1 ? settingFields(parsed.checkId) : [];
  }
  return policyFields(parsed.checkId);
}

function invalidConfigMessage(
  configPath: string,
  issue: ValidationIssue,
): string {
  const best = flattenIssues(issue)
    .filter((candidate) => candidate.code !== "invalid_union")
    .sort((left, right) => issuePath(right).length - issuePath(left).length)[0];
  const selected = best ?? issue;
  const selectedPath = issuePath(selected);
  const parentPath = issue.path.map(String).join(".");
  const path =
    parentPath !== "" &&
    selectedPath !== "root" &&
    !selectedPath.startsWith(parentPath)
      ? `${parentPath}.${selectedPath}`
      : selectedPath;
  const supported = supportedNames(path);
  const help =
    supported.length === 0
      ? ""
      : ` Supported settings include ${supported.join(", ")}.`;
  return `Invalid Zedbee configuration at ${basename(configPath)} (${path}).${help}`;
}

function parseJsonc(
  source: string,
  configPath: string,
  parseErrors: ParseError[],
): unknown {
  try {
    return parse(source, parseErrors, {
      allowTrailingComma: true,
      disallowComments: false,
    });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new ConfigError(
      "CONFIG_INVALID",
      `Invalid Zedbee configuration at ${basename(configPath)}: values are nested too deeply.`,
      configPath,
    );
  }
}

/** The settings as written, once every name and value is one Zedbee knows. */
export function parseConfigFile(
  source: string,
  configPath: string,
): ConfigFile {
  const parseErrors: ParseError[] = [];
  const value: unknown = parseJsonc(source, configPath, parseErrors);

  const firstParseError = parseErrors[0];
  if (firstParseError !== undefined) {
    throw invalidJsonc(configPath, source, firstParseError);
  }

  if (isOutdatedConfig(value)) {
    throw new ConfigError(
      "CONFIG_OUTDATED",
      `${basename(configPath)} was written for an earlier Zedbee release. Run zedbee init to upgrade it; your choices are kept.`,
      configPath,
    );
  }

  const parsed = configFileSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0] as ValidationIssue | undefined;
    throw new ConfigError(
      "CONFIG_INVALID",
      issue === undefined
        ? `Invalid Zedbee configuration at ${basename(configPath)} (root).`
        : invalidConfigMessage(configPath, issue),
      configPath,
    );
  }
  return parsed.data;
}

export function parseConfigSource(
  source: string,
  configPath: string,
): ResolvedConfig {
  const file = parseConfigFile(source, configPath);
  try {
    return resolveConfig(file, configPath);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new ConfigError(
      "CONFIG_INVALID",
      `Invalid Zedbee configuration at ${basename(configPath)}: ${error.message}`,
      configPath,
    );
  }
}
