import { basename } from "node:path";
import { GitCommandError } from "../git/errors.js";
import { ConfigError } from "./config-error.js";

export type GitConfigLocation = "the Git index" | "the target Git commit";

export function isGitResourceFailure(error: unknown): boolean {
  return (
    error instanceof GitCommandError &&
    (error.code === "GIT_ABORTED" || error.code === "GIT_HARD_TIMEOUT")
  );
}

export function unreadableGitConfig(
  configPath: string,
  location: GitConfigLocation,
): ConfigError {
  return new ConfigError(
    "CONFIG_INVALID",
    `Zedbee could not safely read ${basename(configPath)} from ${location}.`,
    configPath,
  );
}

export function missingExplicitGitConfig(
  configPath: string,
  location: GitConfigLocation,
): ConfigError {
  return new ConfigError(
    "CONFIG_INVALID",
    `Zedbee configuration file ${basename(configPath)} does not exist in ${location}.`,
    configPath,
  );
}
