import { isDeepStrictEqual } from "node:util";
import { CONFIG_VERSION } from "#src/core/configuration/config-version.js";
import type { ProfileId } from "#src/core/configuration/profile-ids.js";
import { resolveConfig } from "#src/core/configuration/profiles.js";
import { CHECK_IDS } from "#src/core/catalog/check-ids.js";
import type { CheckId } from "#src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "#src/core/configuration/resolved-config.js";

/** Bounded policy metadata; never includes configuration paths or settings. */
export interface ConfigurationSummary {
  readonly profile: ProfileId | "custom";
  /** Enabled anywhere in configured policy, independent of this scan's input. */
  readonly enabledCheckIds: readonly CheckId[];
}

export function summarizeConfiguration(
  config: ResolvedConfig,
): ConfigurationSummary {
  const builtIn = resolveConfig({
    schemaVersion: CONFIG_VERSION,
    profile: config.profile,
  });
  const customized =
    config.overrides.length > 0 ||
    config.exclusions.length > 0 ||
    !isDeepStrictEqual(config.checks, builtIn.checks);
  return Object.freeze({
    profile: customized ? "custom" : config.profile,
    enabledCheckIds: Object.freeze(
      CHECK_IDS.filter(
        (id) =>
          config.checks[id].severity !== "off" ||
          config.overrides.some((override) => {
            const severity = override.checks[id]?.severity;
            return severity !== undefined && severity !== "off";
          }),
      ),
    ),
  });
}
