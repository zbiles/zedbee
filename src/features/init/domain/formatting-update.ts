import { isRecord } from "../../../shared/is-record.js";
import type { FormattingConfigInput } from "./formatting-config.js";
import {
  importedOverrideEntries,
  engineOverrideEntries,
  isGeneratedOverrideEntry,
} from "./formatting-overrides.js";
import { setJsoncValue } from "./jsonc-edit.js";
import { reconcileGeneratedOverrides } from "./prettier/generated-formatting-overrides.js";
import type { InitFormattingChoice } from "../contract/types.js";

/** The state probed from the existing `checks.formatting` entry. */
interface ExistingFormattingState {
  readonly severity: "off" | "warn" | "error";
  readonly when: "always" | "relevant" | undefined;
  readonly generatedBySetup: boolean;
  readonly object: Record<string, unknown> | undefined;
}

const SEVERITIES: readonly string[] = ["off", "warn", "error"];

/** Read a severity string from `value`, then from `fallback.severity`. */
function readSeverity(
  value: unknown,
  fallback: unknown,
): "off" | "warn" | "error" {
  if (typeof value === "string" && SEVERITIES.includes(value)) {
    return value as "off" | "warn" | "error";
  }
  if (typeof fallback === "string" && SEVERITIES.includes(fallback)) {
    return fallback as "off" | "warn" | "error";
  }
  return "error";
}

function existingFormattingState(
  root: Record<string, unknown>,
): ExistingFormattingState {
  const checksObject = isRecord(root.checks) ? root.checks : {};
  const existing = checksObject.formatting;
  const existingObject = isRecord(existing) ? existing : undefined;
  const severity = readSeverity(existing, existingObject?.severity);
  const whenValue = existingObject?.when;
  const when =
    whenValue === "always" || whenValue === "relevant" ? whenValue : undefined;
  // Ownership of the settings block is proven only by the authorship marker
  // a previous setup wrote; hand-written settings are never destroyed.
  const generatedBySetup = existingObject?.generated === "prettier-copy";

  return {
    severity,
    when,
    generatedBySetup,
    object: existingObject,
  };
}

function whenField(state: ExistingFormattingState): Record<string, unknown> {
  return state.when === undefined ? {} : { when: state.when };
}

function managedFormattingValue(state: ExistingFormattingState): unknown {
  return state.generatedBySetup || state.object === undefined
    ? {
        severity: state.severity,
        engine: "managed",
        ...whenField(state),
      }
    : { ...state.object, engine: "managed" };
}

function offFormattingValue(state: ExistingFormattingState): unknown {
  return state.generatedBySetup || state.object === undefined
    ? state.when === undefined
      ? "off"
      : { severity: "off", when: state.when }
    : { ...state.object, severity: "off" };
}

function projectFormattingValue(
  state: ExistingFormattingState,
  rootProject: boolean,
): unknown {
  return {
    engine: rootProject ? "project" : "managed",
    severity: state.severity,
    ...whenField(state),
  };
}

function copyFormattingValue(
  state: ExistingFormattingState,
  imported: FormattingConfigInput["imported"],
): unknown {
  return {
    severity: state.severity,
    ...whenField(state),
    settings: imported?.settings ?? {},
    generated: "prettier-copy",
  };
}

type FormattingValue = (
  state: ExistingFormattingState,
  formatting: FormattingConfigInput,
) => unknown;

const FORMATTING_VALUES: Readonly<
  Record<InitFormattingChoice, FormattingValue>
> = {
  // "Use Zedbee defaults" restores the bundled default policy: settings
  // Zedbee copied are removed, hand-written settings survive untouched.
  managed: managedFormattingValue,
  off: offFormattingValue,
  // Project mode cannot keep managed settings active anywhere they would
  // combine with a project engine, so the settings block is reset.
  project: (state, formatting) =>
    projectFormattingValue(state, formatting.rootProject ?? true),
  copy: (state, formatting) => copyFormattingValue(state, formatting.imported),
};

/** The override entries setup owns for a choice; the rest own none. */
function generatedEntries(
  formatting: FormattingConfigInput,
): readonly Record<string, unknown>[] {
  if (formatting.choice === "project")
    return engineOverrideEntries(formatting.projectRoots ?? []);
  if (formatting.choice === "copy")
    return importedOverrideEntries(formatting.imported);
  return [];
}

/** The ignore files a settings copy carries over, as exclusions. */
export function copiedExclusions(
  formatting: FormattingConfigInput | undefined,
): readonly unknown[] {
  return formatting?.choice === "copy"
    ? (formatting.imported?.pathExclusions ?? [])
    : [];
}

/** Applies the formatting choice to an existing JSONC configuration. */
export function applyFormattingChoice(
  updated: string,
  root: Record<string, unknown>,
  formatting: FormattingConfigInput,
): string {
  let next = setJsoncValue(
    updated,
    ["checks", "formatting"],
    FORMATTING_VALUES[formatting.choice](
      existingFormattingState(root),
      formatting,
    ),
  );

  // Repeat setup replaces exactly the entries Zedbee generated and preserves
  // every unmarked, hand-authored override.
  const existingExclusions = Array.isArray(root.exclusions)
    ? root.exclusions
    : [];
  const userExclusions = existingExclusions.filter(
    (entry) => !isGeneratedOverrideEntry(entry),
  );
  const finalExclusions = [...userExclusions, ...copiedExclusions(formatting)];
  if (existingExclusions.length > 0 || finalExclusions.length > 0) {
    next = setJsoncValue(next, ["exclusions"], finalExclusions);
  }
  return reconcileGeneratedOverrides(
    next,
    isGeneratedOverrideEntry,
    generatedEntries(formatting),
  );
}
