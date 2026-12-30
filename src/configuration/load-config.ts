import { upgradeConfigSource } from "./upgrade-config.js";
import { LIMITS } from "../settings/limits.js";
import { CONFIG_FILENAME } from "./selection-path.js";
import { constants } from "node:fs";
import { access, open } from "node:fs/promises";
import { basename, join } from "node:path";
import { resolveConfig } from "./profiles.js";
import type { ResolvedConfig } from "./resolved-config.js";
import { ConfigError } from "./config-error.js";
import { parseConfigSource } from "./parse-config.js";
import { unsupportedGitConfig } from "./git-config.js";

export const UNSUPPORTED_CONFIG_FILENAMES = [
  ".zedbeerc.js",
  ".zedbeerc.cjs",
  ".zedbeerc.mjs",
  ".zedbeerc.ts",
  ".zedbeerc.json",
] as const;

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return false;
    }
    throw error;
  }
}

export async function readWorkingTreeConfig(
  configPath: string,
): Promise<string> {
  const tooLarge = () =>
    new ConfigError(
      "CONFIG_INVALID",
      `Zedbee configuration ${basename(configPath)} is too large or could not be read safely from the working tree.`,
      configPath,
    );
  const handle = await open(
    configPath,
    constants.O_RDONLY | constants.O_NONBLOCK,
  );
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > LIMITS.files.configBytes) {
      throw tooLarge();
    }
    const buffer = Buffer.allocUnsafe(LIMITS.files.configBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (bytesRead === 0) {
        break;
      }
      length += bytesRead;
    }
    if (length > LIMITS.files.configBytes) {
      throw tooLarge();
    }
    return buffer.toString("utf8", 0, length);
  } finally {
    await handle.close();
  }
}

export async function loadConfig(
  repositoryRoot: string,
  explicitConfigPath?: string,
): Promise<ResolvedConfig> {
  const configPath =
    explicitConfigPath ?? join(repositoryRoot, CONFIG_FILENAME);
  if (!(await exists(configPath))) {
    if (explicitConfigPath !== undefined) {
      throw new ConfigError(
        "CONFIG_INVALID",
        `Zedbee configuration file ${basename(configPath)} does not exist.`,
        configPath,
      );
    }
    const present = await Promise.all(
      UNSUPPORTED_CONFIG_FILENAMES.map((filename) =>
        exists(join(repositoryRoot, filename)),
      ),
    );
    const unsupportedIndex = present.indexOf(true);
    if (unsupportedIndex !== -1) {
      throw unsupportedGitConfig(
        repositoryRoot,
        UNSUPPORTED_CONFIG_FILENAMES[unsupportedIndex]!,
      );
    }
    return resolveConfig(undefined);
  }

  const source = await readWorkingTreeConfig(configPath);
  return parseConfigSource(source, configPath);
}

/** Reads the settings of an earlier commit, which may predate this release. */
export async function loadEarlierConfig(
  configPath: string,
): Promise<ResolvedConfig> {
  return parseConfigSource(
    upgradeConfigSource(await readWorkingTreeConfig(configPath)),
    configPath,
  );
}
