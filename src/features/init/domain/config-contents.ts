import { withoutByteOrderMark } from "../../../shared/utf8.js";
import { InitRefusalError } from "../contract/refusal.js";
import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import { CONFIG_VERSION } from "../../../core/configuration/config-version.js";
import type { ProfileId } from "../../../core/configuration/profile-ids.js";
import { defined } from "../../../shared/defined.js";
import { parse, type ParseError } from "jsonc-parser";
import { RECOMMENDED_AGENT_GUIDANCE } from "../../../core/configuration/agent-guidance.js";
import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import { upgradeConfigSource } from "../../../core/configuration/upgrade-config.js";
import { isRecord } from "../../../shared/is-record.js";
import {
  newFormattingValue,
  type FormattingConfigInput,
} from "./formatting-config.js";
import {
  engineOverrideEntries,
  importedOverrideEntries,
} from "./formatting-overrides.js";
import {
  applyFormattingChoice,
  copiedExclusions,
} from "./formatting-update.js";
import { setJsoncValue } from "./jsonc-edit.js";
import type { InitOsvUnavailable } from "../contract/types.js";

export interface ConfigSelection {
  readonly profile: ProfileId;
  /** Whether the person chose the profile, rather than init inferring it. */
  readonly profileExplicit: boolean;
  /** The chosen checks, or `undefined` to leave them to the profile. */
  readonly checks: readonly CheckId[] | undefined;
  /** The checks whose choice may be rewritten; every check when omitted. */
  readonly changedChecks: readonly CheckId[] | undefined;
  readonly vulnerabilitiesEnabled: boolean;
  readonly osvUnavailable: InitOsvUnavailable;
  readonly formatting: FormattingConfigInput | undefined;
  readonly schemaReference: string | undefined;
}

const INSTALLED_SCHEMA = "./node_modules/zedbee/schema/zedbee.schema.json";

function newChecks({
  checks,
  vulnerabilitiesEnabled,
  osvUnavailable,
  formatting,
}: ConfigSelection): Record<string, unknown> | undefined {
  const initial =
    checks !== undefined
      ? Object.fromEntries(
          CHECK_IDS.map((check) => [
            check,
            checks.includes(check)
              ? checkDefinition(check)?.executionClass === "network"
                ? { severity: "error", onUnavailable: osvUnavailable }
                : "error"
              : "off",
          ]),
        )
      : vulnerabilitiesEnabled
        ? { vulnerabilities: { onUnavailable: osvUnavailable } }
        : undefined;
  if (formatting === undefined) return initial;
  const severity =
    checks === undefined || checks.includes("formatting") ? "error" : "off";
  return {
    ...(initial ?? {}),
    formatting: newFormattingValue(formatting, severity),
  };
}

function newConfigContents(selection: ConfigSelection): string {
  const { profile, formatting } = selection;
  const checks = newChecks(selection);
  const overrides = [
    ...importedOverrideEntries(formatting?.imported),
    ...engineOverrideEntries(
      formatting?.choice === "project" ? (formatting.projectRoots ?? []) : [],
    ),
  ];
  const exclusions = copiedExclusions(formatting);
  return `${JSON.stringify(
    {
      $schema: selection.schemaReference ?? INSTALLED_SCHEMA,
      schemaVersion: CONFIG_VERSION,
      profile,
      ...defined({ checks }),
      ...(overrides.length === 0 ? {} : { overrides }),
      ...(exclusions.length === 0 ? {} : { exclusions }),
      reporting: {
        agentGuidance: RECOMMENDED_AGENT_GUIDANCE,
      },
    },
    null,
    2,
  )}\n`;
}

function parsedConfig(before: string): Record<string, unknown> {
  const errors: ParseError[] = [];
  const parsed: unknown = parse(withoutByteOrderMark(before), errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0 || !isRecord(parsed)) {
    throw new InitRefusalError(
      "Zedbee could not update .zedbeerc.jsonc, because it is not a valid JSON object.",
    );
  }
  return parsed;
}

/** Turns checks on or off, leaving a selected check's own severity alone. */
function applyCheckSelection(
  source: string,
  existing: Record<string, unknown>,
  checks: readonly CheckId[],
  changedChecks: readonly CheckId[],
): string {
  let updated = source;
  for (const id of changedChecks) {
    const prior = existing[id];
    const selected = checks.includes(id);
    const isObject = typeof prior === "object" && prior !== null;
    const severity = isObject
      ? (prior as { severity?: unknown }).severity
      : prior;
    if (selected && (severity === "warn" || severity === "error")) continue;
    const path = isObject ? ["checks", id, "severity"] : ["checks", id];
    updated = setJsoncValue(updated, path, selected ? "error" : "off");
  }
  return updated;
}

function applyOsvUnavailable(
  source: string,
  onUnavailable: InitOsvUnavailable,
): string {
  const checks: unknown = parse(source)?.checks;
  const existing = isRecord(checks) ? checks.vulnerabilities : undefined;
  if (existing === "off") return source;
  if (existing === "error" || existing === "warn")
    return setJsoncValue(source, ["checks", "vulnerabilities"], {
      severity: existing,
      onUnavailable,
    });
  return setJsoncValue(
    source,
    ["checks", "vulnerabilities", "onUnavailable"],
    onUnavailable,
  );
}

function updatedConfigContents(
  before: string,
  selection: ConfigSelection,
): string {
  const { checks, formatting } = selection;
  const parsed = parsedConfig(before);
  let updated = setJsoncValue(
    before,
    ["$schema"],
    selection.schemaReference ?? INSTALLED_SCHEMA,
  );
  updated = setJsoncValue(updated, ["schemaVersion"], CONFIG_VERSION);
  if (selection.profileExplicit)
    updated = setJsoncValue(updated, ["profile"], selection.profile);
  if (checks !== undefined)
    updated = applyCheckSelection(
      updated,
      (parsed as { checks?: Record<string, unknown> }).checks ?? {},
      checks,
      selection.changedChecks ?? CHECK_IDS,
    );
  if (selection.vulnerabilitiesEnabled)
    updated = applyOsvUnavailable(updated, selection.osvUnavailable);
  if (formatting !== undefined)
    updated = applyFormattingChoice(updated, parsedConfig(updated), formatting);
  return updated.endsWith("\n") ? updated : `${updated}\n`;
}

/** The configuration init proposes, edited in place when one exists. */
export function configContents(
  before: string | null,
  selection: ConfigSelection,
): string {
  return before === null
    ? newConfigContents(selection)
    : updatedConfigContents(upgradeConfigSource(before), selection);
}
