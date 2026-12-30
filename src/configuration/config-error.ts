import { join } from "node:path";
import { CONFIG_FILENAME } from "./selection-path.js";

export type ConfigErrorCode =
  | "CONFIG_INVALID"
  /** Valid for an earlier release; `zedbee init` upgrades it. */
  | "CONFIG_OUTDATED"
  | "CONFIG_UNSUPPORTED";

export class ConfigError extends Error {
  readonly code: ConfigErrorCode;
  readonly configPath: string;
  readonly line?: number;
  readonly column?: number;

  constructor(
    code: ConfigErrorCode,
    message: string,
    configPath: string,
    location?: { line: number; column: number },
  ) {
    super(message);
    this.name = "ConfigError";
    this.code = code;
    this.configPath = configPath;
    if (location !== undefined) {
      this.line = location.line;
      this.column = location.column;
    }
  }
}

export function unsupportedConfigFile(
  repositoryRoot: string,
  filename: string,
): ConfigError {
  return new ConfigError(
    "CONFIG_UNSUPPORTED",
    `Unsupported Zedbee configuration file ${filename}; use ${CONFIG_FILENAME}.`,
    join(repositoryRoot, filename),
  );
}
