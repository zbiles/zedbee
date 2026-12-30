import { posix } from "node:path";
import JSON5 from "json5";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { readJsonData } from "../../../../core/project/read-json.js";
import { readContainedFile } from "../../../../core/project/read-contained-file.js";
import type { SnapshotRegistry } from "../../../../core/project/snapshot-registry.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { isRecord } from "../../../../shared/is-record.js";

const configValueCache = new WeakMap<
  SnapshotRegistry,
  Map<string, Promise<unknown>>
>();

/** One registry is one captured tree, so each file is read and parsed once. */
function cachedConfigValue(
  registry: SnapshotRegistry,
  key: string,
  load: () => Promise<unknown>,
): Promise<unknown> {
  let entries = configValueCache.get(registry);
  if (entries === undefined) {
    entries = new Map();
    configValueCache.set(registry, entries);
  }
  let value = entries.get(key);
  if (value === undefined) {
    value = load();
    entries.set(key, value);
  }
  return value;
}

async function loadPackagePrettierValue(
  registry: SnapshotRegistry,
  path: string,
): Promise<unknown> {
  const manifest =
    posix.basename(path) === "package.json"
      ? await readJsonData(registry, path)
      : parseYaml(
          await readContainedFile(registry, path, {
            maxBytes: LIMITS.files.configBytes,
          }),
        );
  return isRecord(manifest) ? manifest.prettier : undefined;
}

export async function readPackagePrettierValue(
  registry: SnapshotRegistry,
  path: string,
): Promise<unknown> {
  return cachedConfigValue(registry, `package:${path}`, () =>
    loadPackagePrettierValue(registry, path),
  );
}

async function loadConfigValue(
  registry: SnapshotRegistry,
  repositoryPath: string,
): Promise<unknown> {
  const contents = await readContainedFile(registry, repositoryPath, {
    maxBytes: LIMITS.files.configBytes,
  });
  const extension = posix.extname(repositoryPath);
  if (extension === ".json5") return JSON5.parse(contents) as unknown;
  if (extension === ".toml") return parseToml(contents) as unknown;
  if (extension === ".yaml" || extension === ".yml") {
    return parseYaml(contents) as unknown;
  }
  if (extension === ".json") return JSON.parse(contents) as unknown;
  // `.prettierrc` without an extension is JSON or YAML.
  try {
    return JSON.parse(contents) as unknown;
  } catch {
    return parseYaml(contents) as unknown;
  }
}

async function readConfigValue(
  registry: SnapshotRegistry,
  repositoryPath: string,
): Promise<unknown> {
  return cachedConfigValue(registry, `config:${repositoryPath}`, () =>
    loadConfigValue(registry, repositoryPath),
  );
}

export function isPackageManifestConfig(path: string): boolean {
  return ["package.json", "package.yaml"].includes(posix.basename(path));
}

export async function readPrettierConfigData(
  registry: SnapshotRegistry,
  path: string,
): Promise<unknown> {
  return isPackageManifestConfig(path)
    ? readPackagePrettierValue(registry, path)
    : readConfigValue(registry, path);
}
