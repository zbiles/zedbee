import { defined } from "../../../shared/defined.js";
import {
  formattingSettingsSchema,
  type FormattingSettings,
} from "../../../core/configuration/checks/formatting.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { isPatternList } from "../contract/project-protocol.js";
import type { ImportableNativeConfig } from "../../../core/checks/contract/project-prettier.js";

/** Trims an import reply so the parent's protocol limits always accept it. */
export function boundedImport(
  config: ImportableNativeConfig,
): ImportableNativeConfig {
  const limitations = [...config.limitations];
  if (config.overrides.length > LIMITS.projectPrettier.importOverrides) {
    limitations.push(
      `Only the first ${LIMITS.projectPrettier.importOverrides} configuration overrides were copied.`,
    );
  }
  const bounded = limitations.map((entry) =>
    entry.length > LIMITS.projectPrettier.importLimitationLength
      ? `${entry.slice(0, LIMITS.projectPrettier.importLimitationLength - 3)}...`
      : entry,
  );
  return {
    settings: config.settings,
    overrides: config.overrides.slice(
      0,
      LIMITS.projectPrettier.importOverrides,
    ),
    limitations:
      bounded.length > LIMITS.projectPrettier.importLimitations
        ? [
            ...bounded.slice(0, LIMITS.projectPrettier.importLimitations - 1),
            `${bounded.length - (LIMITS.projectPrettier.importLimitations - 1)} further limitations were omitted.`,
          ]
        : bounded,
  };
}

const SUPPORTED_SETTINGS_KEYS: ReadonlySet<string> = new Set(
  Object.keys(formattingSettingsSchema.shape),
);

const SUPPORTED_SETTINGS_SCHEMA = formattingSettingsSchema.partial().strict();

/** Why one own property cannot be copied; undefined when it can be. */
function settingLimitation(
  key: string,
  value: unknown,
  context: string,
): string | undefined {
  if (
    typeof value === "function" ||
    (typeof value === "object" && value !== null)
  )
    return `The ${context} option "${key}" is a dynamic value and was not copied.`;
  if (!SUPPORTED_SETTINGS_KEYS.has(key))
    return `The ${context} option "${key}" is not a managed setting and was not copied.`;
  if (!SUPPORTED_SETTINGS_SCHEMA.safeParse({ [key]: value }).success)
    return `The ${context} option "${key}" has an unsupported value and was not copied.`;
  return undefined;
}

/**
 * Copies only supported plain data values. Own data descriptors are read
 * directly — accessors are never invoked — and every dropped plugin, key, or
 * value is reported as a visible limitation instead of disappearing.
 */
function sanitizeSettings(
  value: unknown,
  limitations: string[],
  context: string,
): Partial<FormattingSettings> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    limitations.push(
      `The ${context} is not a plain object and was not copied.`,
    );
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      descriptor.enumerable !== true ||
      !("value" in descriptor)
    ) {
      limitations.push(
        `The ${context} property "${key}" is an accessor or non-data value and was not copied.`,
      );
      continue;
    }
    const entry: unknown = descriptor.value;
    // Overrides are sanitized separately below. Treating this known metadata
    // key as a dynamic formatting value produces a false limitation even
    // when every override is representable.
    if (key === "overrides") continue;
    if (key === "plugins") {
      if (!Array.isArray(entry) || entry.length > 0) {
        limitations.push(
          "Configured Prettier plugins cannot be copied into managed settings.",
        );
      }
      continue;
    }
    const limitation = settingLimitation(key, entry, context);
    if (limitation === undefined) result[key] = entry;
    else limitations.push(limitation);
  }
  return result as Partial<FormattingSettings>;
}

/** An own data property's value; undefined when absent or an accessor. */
function ownDataValue(object: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && "value" in descriptor
    ? descriptor.value
    : undefined;
}

/** True when the own property exists but is an accessor. */
function isOwnAccessor(object: object, key: string): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor !== undefined && !("value" in descriptor);
}

function sanitizeOverrideEntry(
  entry: unknown,
  limitations: string[],
): ImportableNativeConfig["overrides"][number] | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    limitations.push(
      "An exported configuration override is not a plain object and was not copied.",
    );
    return undefined;
  }
  const files = ownDataValue(entry, "files");
  if (!isPatternList(files)) {
    limitations.push(
      "An exported configuration override has no usable files pattern and was not copied.",
    );
    return undefined;
  }
  const excludeFiles = ownDataValue(entry, "excludeFiles");
  if (
    isOwnAccessor(entry, "excludeFiles") ||
    (excludeFiles !== undefined && !isPatternList(excludeFiles))
  ) {
    limitations.push(
      "An override has invalid or non-data excludeFiles and was not copied.",
    );
    return undefined;
  }
  const settings = sanitizeSettings(
    ownDataValue(entry, "options"),
    limitations,
    "override",
  );
  if (Object.keys(settings).length === 0) {
    limitations.push(
      "An exported configuration override has no supported settings and was not copied.",
    );
    return undefined;
  }
  return {
    files,
    ...defined({ excludeFiles }),
    settings,
  };
}

/** Copies what managed settings can represent and reports the rest. */
export function representableConfig(exported: unknown): ImportableNativeConfig {
  const limitations: string[] = [];
  if (typeof exported === "function") {
    limitations.push(
      "The exported configuration is a function and its dynamic values cannot be represented.",
    );
    return { settings: {}, overrides: [], limitations };
  }
  if (
    typeof exported !== "object" ||
    exported === null ||
    Array.isArray(exported)
  ) {
    limitations.push(
      "The exported configuration is not a plain object and cannot be represented.",
    );
    return { settings: {}, overrides: [], limitations };
  }
  const settings = sanitizeSettings(exported, limitations, "configuration");
  const overrides: ImportableNativeConfig["overrides"][number][] = [];
  const overridesValue = ownDataValue(exported, "overrides");
  if (overridesValue !== undefined && !Array.isArray(overridesValue)) {
    limitations.push(
      "The exported overrides value is not an array and was not copied.",
    );
  }
  if (Array.isArray(overridesValue)) {
    for (const entry of overridesValue) {
      const sanitized = sanitizeOverrideEntry(entry, limitations);
      if (sanitized !== undefined) overrides.push(sanitized);
    }
  }
  return { settings, overrides, limitations };
}
