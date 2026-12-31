import { posix } from "node:path";
import type {
  ImportableNativeConfig,
  ImportedFormattingOverride,
} from "../../../../core/checks/contract/project-prettier.js";
import type { FormattingSettings } from "../../../../core/configuration/checks/formatting.js";
import type { SnapshotRegistry } from "../../../../core/files/snapshot-registry.js";
import { isRecord } from "../../../../shared/is-record.js";
import {
  isPackageManifestConfig,
  readPrettierConfigData,
} from "./config-data.js";
import { parseOverrides } from "./copyable-overrides.js";
import {
  SUPPORTED_OPTION_KEYS,
  supportedSettings,
} from "./copyable-settings.js";
import { EXECUTABLE_CONFIG_EXTENSIONS as EXECUTABLE_EXTENSIONS } from "../../../formatting/index.js";
import { editorConfigImport } from "./editorconfig.js";

interface ParsedConfigData {
  readonly settings: Partial<FormattingSettings>;
  readonly overrides: readonly ImportedFormattingOverride[];
  readonly limitations: readonly string[];
}

function classifyConfigValue(
  value: unknown,
  limitations: string[],
  prefix: string,
): ParsedConfigData {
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

/** Configuration data to copy, or `undefined` after reporting why there is none. */
async function copyableConfigValue(
  registry: SnapshotRegistry,
  configPath: string,
  evaluated: ImportableNativeConfig | undefined,
  limitations: string[],
): Promise<{ readonly value: unknown } | undefined> {
  if (evaluated !== undefined) {
    limitations.push(...evaluated.limitations);
    return {
      value: {
        ...evaluated.settings,
        overrides: evaluated.overrides.map(({ settings, ...override }) => ({
          ...override,
          options: settings,
        })),
      },
    };
  }
  if (EXECUTABLE_EXTENSIONS.has(posix.extname(configPath))) {
    limitations.push(
      `The Prettier configuration ${configPath} is executable; its dynamic values cannot be copied as inert settings.`,
    );
    return undefined;
  }
  let value: unknown;
  try {
    value = await readPrettierConfigData(registry, configPath);
  } catch {
    limitations.push(
      `The Prettier configuration ${configPath} could not be parsed as data.`,
    );
    return undefined;
  }
  if (typeof value === "string") {
    const context = isPackageManifestConfig(configPath)
      ? `${posix.basename(configPath)} Prettier field in ${configPath}`
      : `Prettier configuration ${configPath}`;
    limitations.push(
      `The ${context} references a shared configuration that cannot be copied as inert settings.`,
    );
    return undefined;
  }
  return { value };
}

async function loadProjectConfig(
  registry: SnapshotRegistry,
  configPath: string,
  editorScope: string,
  evaluated: ImportableNativeConfig | undefined,
): Promise<ParsedConfigData> {
  const configRoot = posix.dirname(configPath);
  const limitations: string[] = [];
  const config = await copyableConfigValue(
    registry,
    configPath,
    evaluated,
    limitations,
  );
  if (config === undefined) return { settings: {}, overrides: [], limitations };
  const prefix = configRoot === "." ? "" : configRoot;
  const classified = classifyConfigValue(config.value, limitations, prefix);
  // Prettier configuration files win over applicable .editorconfig values;
  // the data-only copy therefore fills only the keys the configuration omits.
  const editorConfig = await editorConfigImport(
    registry,
    editorScope,
    classified.settings,
  );
  limitations.push(...editorConfig.limitations);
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
    settings: { ...editorConfig.settings, ...classified.settings },
    overrides: Object.freeze([...editorOverrides, ...classified.overrides]),
  };
}

export async function loadScope(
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
