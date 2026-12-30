import { LIMITS } from "../../settings/limits.js";
import type { PathExclusion } from "../../configuration/schema.js";
import { posix } from "node:path";
import JSON5 from "json5";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import semver from "semver";
import {
  DEFAULT_FORMATTING_SETTINGS,
  formattingSettingsSchema,
  type FormattingSettings,
} from "../../configuration/checks/formatting.js";
import type {
  ImportableNativeConfig,
  ImportedFormattingOverride,
} from "../../checks/prettier/project-types.js";
import type { SnapshotRegistry } from "../../project/snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { readJsonData } from "../../project/read-json.js";
import { captureWorkingTreeRegistry } from "../../project/working-tree-registry.js";
import {
  discoverProjectPrettier,
  EXECUTABLE_CONFIG_EXTENSIONS as EXECUTABLE_EXTENSIONS,
  type ProjectPrettierDiscovery,
} from "./discovery.js";
import { editorConfigImport } from "./editorconfig.js";
import { isRecord } from "../../shared/is-record.js";
const SUPPORTED_OPTION_KEYS = new Set(Object.keys(DEFAULT_FORMATTING_SETTINGS));
const SUPPORTED_SETTINGS_SCHEMA = formattingSettingsSchema.partial();

/** Prettier configuration precedence; first existing file wins in each project. */
const LEGACY_CONFIG_PRECEDENCE = [
  "package.json",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yaml",
  ".prettierrc.yml",
  ".prettierrc.json5",
  ".prettierrc.js",
  ".prettierrc.mjs",
  ".prettierrc.cjs",
  "prettier.config.js",
  "prettier.config.mjs",
  "prettier.config.cjs",
  ".prettierrc.toml",
] as const;

const MODERN_CONFIG_PRECEDENCE = [
  "package.json",
  "package.yaml",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.js",
  "prettier.config.js",
  ".prettierrc.ts",
  "prettier.config.ts",
  ".prettierrc.mjs",
  "prettier.config.mjs",
  ".prettierrc.mts",
  "prettier.config.mts",
  ".prettierrc.cjs",
  "prettier.config.cjs",
  ".prettierrc.cts",
  "prettier.config.cts",
  ".prettierrc.toml",
] as const;

const PACKAGE_YAML_CONFIG_PRECEDENCE = [
  "package.json",
  "package.yaml",
  ...LEGACY_CONFIG_PRECEDENCE.slice(1),
] as const;

function configPrecedence(version: string): readonly string[] {
  if (semver.gte(version, "3.5.0")) return MODERN_CONFIG_PRECEDENCE;
  if (semver.gte(version, "3.3.0")) return PACKAGE_YAML_CONFIG_PRECEDENCE;
  return LEGACY_CONFIG_PRECEDENCE;
}

export interface PrettierSettingsImportPreview {
  readonly pathExclusions?: readonly PathExclusion[];
  readonly settings: Partial<FormattingSettings>;
  readonly overrides: readonly ImportedFormattingOverride[];
  readonly limitations: readonly string[];
  readonly executableConfigs: readonly {
    readonly projectRoot: string;
    readonly configPath: string;
  }[];
  readonly sharedConfigs: readonly {
    readonly projectRoot: string;
    readonly configPath: string;
    readonly specifier: string;
  }[];
}

interface ParsedConfigData {
  readonly settings: Partial<FormattingSettings>;
  readonly overrides: readonly ImportedFormattingOverride[];
  readonly limitations: readonly string[];
}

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

async function readPackagePrettierValue(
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

function isPackageManifestConfig(path: string): boolean {
  return ["package.json", "package.yaml"].includes(posix.basename(path));
}

async function readPrettierConfigData(
  registry: SnapshotRegistry,
  path: string,
): Promise<unknown> {
  return isPackageManifestConfig(path)
    ? readPackagePrettierValue(registry, path)
    : readConfigValue(registry, path);
}

function patternList(value: unknown): readonly string[] | undefined {
  if (typeof value === "string") return Object.freeze([value]);
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return Object.freeze([...value]);
  }
  return undefined;
}

function scopedPattern(
  prefix: string,
  pattern: string,
  basename: boolean,
): string {
  const relative = basename
    ? `**/${pattern}`
    : pattern.replace(/^(?:\.\/)+/u, "");
  // Glob syntax is not a filesystem path: internal /./ segments affect native
  // matching and must survive rebasing into a nested configuration scope.
  return prefix === "" || prefix === "." ? relative : `${prefix}/${relative}`;
}

function splitNegation(pattern: string): { pattern: string; negated: boolean } {
  let count = 0;
  while (pattern[count] === "!" && pattern[count + 1] !== "(") count++;
  return { pattern: pattern.slice(count), negated: count % 2 === 1 };
}

function supportedSettings(
  value: unknown,
  limitations: string[],
  context: string,
): Partial<FormattingSettings> {
  if (!isRecord(value)) {
    limitations.push(`${context} settings are not a plain object.`);
    return {};
  }
  const candidate: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    if (!SUPPORTED_OPTION_KEYS.has(key)) {
      limitations.push(`${context} option "${key}" is not a managed setting.`);
      continue;
    }
    candidate[key] = value[key];
  }
  const parsed = SUPPORTED_SETTINGS_SCHEMA.safeParse(candidate);
  if (!parsed.success) {
    for (const key of Object.keys(candidate)) {
      const single = SUPPORTED_SETTINGS_SCHEMA.safeParse({
        [key]: candidate[key],
      });
      if (!single.success) {
        limitations.push(
          `${context} option "${key}" has an unsupported value.`,
        );
        delete candidate[key];
      }
    }
    return candidate as unknown as Partial<FormattingSettings>;
  }
  return parsed.data as unknown as Partial<FormattingSettings>;
}

function parseOverrides(
  value: unknown,
  limitations: string[],
  prefix: string,
): readonly ImportedFormattingOverride[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    limitations.push(
      "Prettier overrides are not an array and were not copied.",
    );
    return [];
  }
  const overrides: ImportedFormattingOverride[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) {
      limitations.push("A Prettier override entry is not a plain object.");
      continue;
    }
    const files = patternList(entry.files);
    if (files === undefined || files.length === 0) {
      limitations.push(
        "A Prettier override entry has no usable files pattern.",
      );
      continue;
    }
    const parsedExclusions =
      entry.excludeFiles === undefined ? [] : patternList(entry.excludeFiles);
    if (
      parsedExclusions === undefined ||
      parsedExclusions.some((pattern) => pattern.trim().length === 0)
    ) {
      limitations.push(
        "A Prettier override has invalid excludeFiles and was not copied.",
      );
      continue;
    }
    const excludeFiles = parsedExclusions;
    const settings = supportedSettings(
      entry.options,
      limitations,
      "Prettier override",
    );
    // Native Prettier partitions includes by basename/path matching, and
    // uses that same mode for every exclusion in the corresponding group.
    // Negated exclusions require intersections unavailable in managed globs.
    if (excludeFiles.some((pattern) => splitNegation(pattern).negated)) {
      limitations.push(
        "A Prettier override has negated excludeFiles that cannot be copied exactly.",
      );
      continue;
    }
    for (const basename of [true, false]) {
      const group = files.filter(
        (pattern) => !pattern.includes("/") === basename,
      );
      if (group.length === 0) continue;
      const exclusions: string[] = [];
      let representable = true;
      for (const exclusion of excludeFiles) {
        let pattern = splitNegation(exclusion).pattern;
        if (basename) {
          // A globstar can consume zero directories even when native matching
          // receives just the basename. Literal directory segments cannot.
          pattern = pattern
            .replace(/^(?:\.\/)+/u, "")
            .replace(/^(?:\*\*\/)+/u, "")
            .replace(/(?:\/\*\*)+$/u, "");
          if (pattern.includes("/")) {
            if (/[{}()[\]]/u.test(pattern)) {
              limitations.push(
                "A Prettier override has basename excludeFiles with slash-containing alternatives that cannot be copied exactly.",
              );
              representable = false;
            }
            continue;
          }
        }
        exclusions.push(scopedPattern(prefix, pattern, basename));
      }
      if (!representable) continue;
      const positive: string[] = [];
      for (const file of group) {
        const parsed = splitNegation(file);
        const pattern = scopedPattern(prefix, parsed.pattern, basename);
        if (parsed.negated) {
          overrides.push(
            Object.freeze({
              files: Object.freeze([scopedPattern(prefix, "**/*", false)]),
              excludeFiles: Object.freeze([...exclusions, pattern]),
              settings,
            }),
          );
        } else positive.push(pattern);
      }
      if (positive.length > 0)
        overrides.push(
          Object.freeze({
            files: Object.freeze(positive),
            excludeFiles: Object.freeze(exclusions),
            settings,
          }),
        );
    }
  }
  return Object.freeze(overrides);
}

function classifyConfigValue(
  value: unknown,
  executable: boolean,
  limitations: string[],
  prefix: string,
): ParsedConfigData {
  if (executable) {
    limitations.push(
      "This project uses an executable or shared Prettier configuration; its dynamic values cannot be copied as inert settings.",
    );
    return { settings: {}, overrides: [], limitations };
  }
  if (!isRecord(value)) {
    limitations.push("The Prettier configuration is not a plain object.");
    return { settings: {}, overrides: [], limitations };
  }

  const optionValues: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    if (key === "overrides" || key === "$schema") continue;
    if (key === "plugins") {
      limitations.push(
        "Configured Prettier plugins cannot be copied into managed settings.",
      );
      continue;
    }
    if (!SUPPORTED_OPTION_KEYS.has(key)) {
      limitations.push(`Prettier option "${key}" is not a managed setting.`);
      continue;
    }
    optionValues[key] = value[key];
  }
  const settings = supportedSettings(optionValues, limitations, "Prettier");
  const overrides = parseOverrides(value.overrides, limitations, prefix);
  return { settings, overrides, limitations };
}

async function selectedConfigPaths(
  registry: SnapshotRegistry,
  discovery: ProjectPrettierDiscovery,
  limitations: string[],
): Promise<readonly string[]> {
  const available = new Set(discovery.configPaths);
  const directories = new Set(
    discovery.configPaths.map((path) => {
      const directory = posix.dirname(path);
      return directory === "" ? "." : directory;
    }),
  );
  directories.add(discovery.projectRoot);
  const selected: string[] = [];
  for (const directory of [...directories].sort((left, right) => {
    const depth = left.split("/").length - right.split("/").length;
    return depth === 0 ? left.localeCompare(right) : depth;
  })) {
    const select = async (
      precedence: readonly string[],
    ): Promise<string | undefined> => {
      for (const name of precedence) {
        const path = directory === "." ? name : posix.join(directory, name);
        if (name === "package.json" || name === "package.yaml") {
          if (name === "package.json" && directory !== discovery.projectRoot)
            continue;
          if (registry.resolve(path)?.targetKind === "file") {
            try {
              if (
                (await readPackagePrettierValue(registry, path)) !== undefined
              )
                return path;
            } catch {
              // Native search skips package manifests it cannot parse.
            }
          }
        } else if (available.has(path)) return path;
      }
      return undefined;
    };
    const exactDeclaredVersion = semver.valid(discovery.declaredRange ?? "");
    const knownVersion = discovery.version ?? exactDeclaredVersion ?? undefined;
    if (knownVersion !== undefined) {
      const path = await select(configPrecedence(knownVersion));
      if (path !== undefined) selected.push(path);
      continue;
    }
    const candidates = new Set(
      await Promise.all([
        select(LEGACY_CONFIG_PRECEDENCE),
        select(PACKAGE_YAML_CONFIG_PRECEDENCE),
        select(MODERN_CONFIG_PRECEDENCE),
      ]),
    );
    if (candidates.size > 1) {
      limitations.push(
        `Prettier configuration precedence in ${directory} cannot be determined until the declared formatter version is installed.`,
      );
      continue;
    }
    const path = [...candidates][0];
    if (path !== undefined) selected.push(path);
  }
  return Object.freeze(selected);
}

async function loadProjectConfig(
  registry: SnapshotRegistry,
  configPath: string,
  editorScope?: string,
  evaluated?: ImportableNativeConfig,
): Promise<
  ParsedConfigData & {
    readonly configPath: string;
    readonly configRoot: string;
  }
> {
  const configRoot =
    posix.dirname(configPath) === "" ? "." : posix.dirname(configPath);
  const limitations: string[] = [];
  const executable = EXECUTABLE_EXTENSIONS.has(posix.extname(configPath));
  if (executable && evaluated === undefined) {
    limitations.push(
      `The Prettier configuration ${configPath} is executable; its dynamic values cannot be copied as inert settings.`,
    );
    return { settings: {}, overrides: [], limitations, configPath, configRoot };
  }
  let value: unknown;
  if (evaluated !== undefined) {
    limitations.push(...evaluated.limitations);
    value = {
      ...evaluated.settings,
      overrides: evaluated.overrides.map(({ settings, ...override }) => ({
        ...override,
        options: settings,
      })),
    };
  } else {
    try {
      value = await readPrettierConfigData(registry, configPath);
    } catch {
      limitations.push(
        `The Prettier configuration ${configPath} could not be parsed as data.`,
      );
      return {
        settings: {},
        overrides: [],
        limitations,
        configPath,
        configRoot,
      };
    }
    if (typeof value === "string") {
      const context = isPackageManifestConfig(configPath)
        ? `${posix.basename(configPath)} Prettier field in ${configPath}`
        : `Prettier configuration ${configPath}`;
      limitations.push(
        `The ${context} references a shared configuration that cannot be copied as inert settings.`,
      );
      return {
        settings: {},
        overrides: [],
        limitations,
        configPath,
        configRoot,
      };
    }
  }
  const prefix = configRoot === "." ? "" : configRoot;
  const classified = classifyConfigValue(value, false, limitations, prefix);
  // Prettier configuration files win over applicable .editorconfig values;
  // the data-only copy therefore fills only the keys the configuration omits.
  const editorConfig = await editorConfigImport(
    registry,
    editorScope ?? configRoot,
  );
  limitations.push(...editorConfig.limitations);
  const settings = { ...editorConfig.settings, ...classified.settings };
  const editorOverrides = editorConfig.overrides.map((override) => ({
    ...override,
    settings: Object.freeze(
      Object.fromEntries(
        Object.entries(override.settings).filter(
          ([key]) => !(key in classified.settings),
        ),
      ),
    ) as Partial<FormattingSettings>,
  }));
  return {
    ...classified,
    settings,
    overrides: Object.freeze([...editorOverrides, ...classified.overrides]),
    configPath,
    configRoot,
  };
}

async function importIgnoreFiles(
  registry: SnapshotRegistry,
  projectRoot: string,
  limitations: string[],
): Promise<readonly PathExclusion[]> {
  const exclusions: PathExclusion[] = [];
  for (const name of [".prettierignore", ".gitignore"]) {
    const path = projectRoot === "." ? name : posix.join(projectRoot, name);
    if (registry.resolve(path)?.targetKind !== "file") continue;
    try {
      const contents = await readContainedFile(registry, path, {
        maxBytes: LIMITS.files.editorConfigBytes,
      });
      const files = contents.split(/\r\n|\n|\r/u);
      if (
        files.length > LIMITS.projectPrettier.ignoreLines ||
        contents.includes("\0")
      )
        throw new Error("Unsupported ignore file");
      exclusions.push(
        Object.freeze({
          syntax: "gitignore",
          basePath: projectRoot,
          files: Object.freeze(files),
          checks: Object.freeze(["formatting"] as const),
          reason: `Copied from ${path}`.slice(0, 200),
          generated: "prettier-copy",
        }),
      );
    } catch {
      limitations.push(
        `${path} could not be copied within the ignore-file limits.`,
      );
    }
  }
  return exclusions;
}

interface ConfigEntry {
  readonly projectRoot: string;
  readonly configPath: string;
}

interface SharedConfigEntry extends ConfigEntry {
  readonly specifier: string;
}

export function orderedConfigEntries<
  T extends { projectRoot: string; configPath: string },
>(entries: readonly T[]): readonly T[] {
  const unique = new Map<string, T>();
  for (const entry of entries) {
    const key = JSON.stringify([entry.projectRoot, entry.configPath]);
    if (!unique.has(key)) unique.set(key, entry);
  }
  return Object.freeze(
    [...unique.values()].sort(
      (left, right) =>
        left.projectRoot.localeCompare(right.projectRoot) ||
        left.configPath.localeCompare(right.configPath),
    ),
  );
}

async function collectConfigPaths(
  registry: SnapshotRegistry,
  discoveries: readonly ProjectPrettierDiscovery[],
  limitations: string[],
  configs: Map<string, string>,
  executableConfigs: ConfigEntry[],
  sharedConfigs: SharedConfigEntry[],
): Promise<void> {
  for (const discovery of discoveries) {
    for (const path of await selectedConfigPaths(
      registry,
      discovery,
      limitations,
    )) {
      configs.set(posix.dirname(path), path);
      if (EXECUTABLE_EXTENSIONS.has(posix.extname(path))) {
        executableConfigs.push({
          projectRoot: discovery.projectRoot,
          configPath: path,
        });
      } else {
        try {
          const value = await readPrettierConfigData(registry, path);
          if (typeof value === "string")
            sharedConfigs.push({
              projectRoot: discovery.projectRoot,
              configPath: path,
              specifier: value,
            });
        } catch {
          // loadProjectConfig reports unreadable data without evaluating it.
        }
      }
    }
  }
}

async function collectIgnoreExclusions(
  registry: SnapshotRegistry,
  discoveries: readonly ProjectPrettierDiscovery[],
  limitations: string[],
): Promise<PathExclusion[]> {
  const ignoreRoots = new Set([
    ".",
    ...discoveries.map((entry) => entry.projectRoot),
  ]);
  for (const entry of registry.entries()) {
    if (
      posix.basename(entry.repositoryPath) === "package.json" &&
      entry.targetKind === "file"
    )
      ignoreRoots.add(posix.dirname(entry.repositoryPath));
  }
  const pathExclusions: PathExclusion[] = [];
  for (const root of [...ignoreRoots].sort())
    pathExclusions.push(
      ...(await importIgnoreFiles(registry, root, limitations)),
    );
  return pathExclusions;
}

function orderedScopes(
  registry: SnapshotRegistry,
  configs: ReadonlyMap<string, string>,
): string[] {
  const scopes = new Set(configs.keys());
  for (const entry of registry.entries()) {
    if (
      posix.basename(entry.repositoryPath) === ".editorconfig" &&
      entry.targetKind === "file"
    )
      scopes.add(posix.dirname(entry.repositoryPath));
  }
  return [...scopes].sort(
    (a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b),
  );
}

async function loadScope(
  registry: SnapshotRegistry,
  configs: ReadonlyMap<string, string>,
  evaluatedConfigs: ReadonlyMap<string, ImportableNativeConfig>,
  scope: string,
): Promise<ParsedConfigData> {
  let owner = scope;
  while (!configs.has(owner) && owner !== ".") owner = posix.dirname(owner);
  const path = configs.get(owner);
  if (path !== undefined)
    return loadProjectConfig(registry, path, scope, evaluatedConfigs.get(path));
  const editor = await editorConfigImport(registry, scope);
  return {
    settings: editor.settings,
    overrides: editor.overrides,
    limitations: editor.limitations,
  };
}

function rebasedOverrideFiles(
  scope: string,
  pattern: string,
  limitations: string[],
): string | undefined {
  if (scope === "." || pattern.startsWith(`${scope}/`)) return pattern;
  if (pattern.startsWith("**/")) return `${scope}/${pattern}`;
  const segments = pattern.split("/");
  const wildcard = segments.findIndex(
    (part) => part.includes("\\") || /[*?{}()[\]!]/u.test(part),
  );
  const staticRoot = segments.slice(0, wildcard < 0 ? -1 : wildcard).join("/");
  // A path group outside this EditorConfig subtree cannot match here.
  // Keep reporting intersecting complex globs we cannot narrow exactly.
  if (
    staticRoot !== "" &&
    staticRoot !== "." &&
    scope !== staticRoot &&
    !scope.startsWith(`${staticRoot}/`) &&
    !staticRoot.startsWith(`${scope}/`)
  )
    return undefined;
  limitations.push(
    `Prettier pattern ${pattern} cannot be copied into EditorConfig scope ${scope} exactly.`,
  );
  return pattern;
}

export async function previewPrettierSettingsImport(
  repositoryRoot: string,
  evaluatedConfigs: ReadonlyMap<string, ImportableNativeConfig> = new Map(),
  discoveries?: readonly ProjectPrettierDiscovery[],
): Promise<PrettierSettingsImportPreview> {
  let canonicalRoot: string;
  try {
    canonicalRoot = await canonicalizeSnapshotRoot(repositoryRoot);
  } catch {
    return {
      settings: {},
      overrides: [],
      limitations: [],
      executableConfigs: [],
      sharedConfigs: [],
    };
  }
  const registry = await captureWorkingTreeRegistry(canonicalRoot);
  const resolvedDiscoveries =
    discoveries ?? (await discoverProjectPrettier(repositoryRoot));

  const limitations: string[] = [];
  let settings: Partial<FormattingSettings> = {};
  const overrides: ImportedFormattingOverride[] = [];
  const configs = new Map<string, string>();
  const executableConfigs: ConfigEntry[] = [];
  const sharedConfigs: SharedConfigEntry[] = [];
  await collectConfigPaths(
    registry,
    resolvedDiscoveries,
    limitations,
    configs,
    executableConfigs,
    sharedConfigs,
  );
  const pathExclusions = await collectIgnoreExclusions(
    registry,
    resolvedDiscoveries,
    limitations,
  );

  for (const scope of orderedScopes(registry, configs)) {
    const loaded = await loadScope(registry, configs, evaluatedConfigs, scope);
    limitations.push(...loaded.limitations);
    if (scope === ".") {
      settings = loaded.settings;
    } else {
      overrides.push(
        Object.freeze({
          files: Object.freeze([`${scope}/**`]),
          excludeFiles: Object.freeze([]),
          settings: Object.freeze({
            ...DEFAULT_FORMATTING_SETTINGS,
            ...loaded.settings,
          }),
        }),
      );
    }
    for (const override of loaded.overrides) {
      const files = override.files
        .map((pattern) => rebasedOverrideFiles(scope, pattern, limitations))
        .filter((pattern): pattern is string => pattern !== undefined);
      if (files.length)
        overrides.push(
          Object.freeze({ ...override, files: Object.freeze(files) }),
        );
    }
  }

  return {
    settings,
    overrides: Object.freeze(overrides),
    limitations: Object.freeze([...new Set(limitations)]),
    executableConfigs: orderedConfigEntries(executableConfigs),
    sharedConfigs: orderedConfigEntries(sharedConfigs),
    ...(pathExclusions.length === 0
      ? {}
      : { pathExclusions: Object.freeze(pathExclusions) }),
  };
}
