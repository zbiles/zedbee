import { posix } from "node:path";
import type {
  ImportableNativeConfig,
  ImportedFormattingOverride,
} from "../../../../core/checks/contract/project-prettier.js";
import {
  DEFAULT_FORMATTING_SETTINGS,
  type FormattingSettings,
} from "../../../../core/configuration/checks/formatting.js";
import type { PathExclusion } from "../../../../core/configuration/resolved-config.js";
import { canonicalizeSnapshotRoot } from "../../../../core/project/snapshot-root.js";
import type { SnapshotRegistry } from "../../../../core/project/snapshot-registry.js";
import { captureWorkingTreeRegistry } from "../../../../core/project/working-tree-registry.js";
import { readPrettierConfigData } from "./config-data.js";
import { selectedConfigPaths } from "./config-selection.js";
import {
  discoverProjectPrettier,
  EXECUTABLE_CONFIG_EXTENSIONS as EXECUTABLE_EXTENSIONS,
  type ProjectPrettierDiscovery,
} from "../../data/prettier/discovery.js";
import { collectIgnoreExclusions } from "./ignore-exclusions.js";
import { loadScope } from "./project-config.js";

interface PrettierSettingsImportPreview {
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

/** The configuration files found, sorted by how they can be read. */
interface CollectedConfigs {
  /** Selected file by the directory it governs. */
  readonly configs: Map<string, string>;
  readonly executableConfigs: ConfigEntry[];
  readonly sharedConfigs: SharedConfigEntry[];
}

async function collectConfigPaths(
  registry: SnapshotRegistry,
  discoveries: readonly ProjectPrettierDiscovery[],
  limitations: string[],
  { configs, executableConfigs, sharedConfigs }: CollectedConfigs,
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

/** A nested scope's own settings come first, so its overrides win over them. */
function scopeOverrides(
  scope: string,
  loaded: Awaited<ReturnType<typeof loadScope>>,
  limitations: string[],
): readonly ImportedFormattingOverride[] {
  const base =
    scope === "."
      ? []
      : [
          Object.freeze({
            files: Object.freeze([`${scope}/**`]),
            excludeFiles: Object.freeze([]),
            settings: Object.freeze({
              ...DEFAULT_FORMATTING_SETTINGS,
              ...loaded.settings,
            }),
          }),
        ];
  const rebased = loaded.overrides.flatMap((override) => {
    const files = override.files
      .map((pattern) => rebasedOverrideFiles(scope, pattern, limitations))
      .filter((pattern): pattern is string => pattern !== undefined);
    return files.length === 0
      ? []
      : [Object.freeze({ ...override, files: Object.freeze(files) })];
  });
  return [...base, ...rebased];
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
  await collectConfigPaths(registry, resolvedDiscoveries, limitations, {
    configs,
    executableConfigs,
    sharedConfigs,
  });
  const pathExclusions = await collectIgnoreExclusions(
    registry,
    resolvedDiscoveries,
    limitations,
  );

  for (const scope of orderedScopes(registry, configs)) {
    const loaded = await loadScope(registry, configs, evaluatedConfigs, scope);
    limitations.push(...loaded.limitations);
    if (scope === ".") settings = loaded.settings;
    overrides.push(...scopeOverrides(scope, loaded, limitations));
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
