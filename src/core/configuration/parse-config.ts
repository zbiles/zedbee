import { withoutByteOrderMark } from "../../shared/utf8.js";
import { parse, type ParseError, printParseErrorCode } from "jsonc-parser";
import { basename } from "node:path";
import { ConfigError } from "./config-error.js";
import { describeConfigProblem, lineAndColumn } from "./config-problem.js";
import { configFileSchema, type ConfigFile } from "./schema.js";
import type { ResolvedConfig } from "./resolved-config.js";
import { isOutdatedConfig } from "./upgrade-config.js";
import { resolveConfig } from "./profiles.js";

/** "CommaExpected" reads as "comma expected". */
function syntaxProblem(error: ParseError): string {
  return printParseErrorCode(error.error)
    .replace(/(?<=[a-z])(?=[A-Z])/gu, " ")
    .toLowerCase();
}

function invalidJsonc(
  configPath: string,
  source: string,
  error: ParseError,
): ConfigError {
  const location = lineAndColumn(source, error.offset);
  return new ConfigError(
    "CONFIG_INVALID",
    `Invalid Zedbee configuration at ${basename(configPath)}:${location.line}:${location.column} (${syntaxProblem(error)}).`,
    configPath,
    location,
  );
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
export function parseConfigFile(text: string, configPath: string): ConfigFile {
  const source = withoutByteOrderMark(text);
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
    const { path, location, explanation } = describeConfigProblem(
      source,
      parsed.error,
    );
    throw new ConfigError(
      "CONFIG_INVALID",
      `Invalid Zedbee configuration at ${basename(configPath)}:${location.line}:${location.column} (${path}): ${explanation}`,
      configPath,
      location,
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
