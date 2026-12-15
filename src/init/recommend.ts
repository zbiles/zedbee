import { reconcileGeneratedOverrides } from "./generated-formatting-overrides.js";
import {
  configureInitEslint,
  PROJECT_ESLINT_DISCLOSURE,
} from "./eslint-setup.js";
import { createHash } from "node:crypto";
import {
  applyEdits,
  modify,
  parse,
  type ModificationOptions,
  type ParseError,
} from "jsonc-parser";
import {
  CHECK_IDS,
  PROFILE_IDS,
  type ProfileId,
  type CheckId,
} from "../config/schema.js";
import type { Environment, RepositoryInspection } from "../inspection/types.js";
import { RECOMMENDED_AGENT_GUIDANCE } from "../reporting/agent-guidance.js";
import { INIT_JSONC_EDIT_OPTIONS, OSV_NETWORK_DISCLOSURE } from "./types.js";
import type {
  CreateInitProposalOptions,
  InitFileChange,
  InitFormattingChoice,
  InitFormattingImport,
  InitHookActivation,
  InitOsvUnavailable,
  InitProposal,
  ResolvedHookChoice,
} from "./types.js";

function formattingPolicyValue(
  choice: InitFormattingChoice,
  imported: InitFormattingImport | undefined,
  rootProject: boolean,
  severity: "off" | "error",
): unknown {
  if (choice === "off") return "off";
  if (choice === "project") {
    return {
      engine: rootProject ? "project" : "managed",
      severity: "error",
    };
  }
  if (choice === "copy") {
    return {
      severity: "error",
      settings: imported?.settings ?? {},
      generated: "prettier-copy",
    };
  }
  return severity;
}

function importedOverrideEntries(
  imported: InitFormattingImport | undefined,
): readonly Record<string, unknown>[] {
  if (imported === undefined) return [];
  return imported.overrides.map((override) => ({
    files: [...override.files],
    ...(override.excludeFiles.length === 0
      ? {}
      : { excludeFiles: [...override.excludeFiles] }),
    checks: { formatting: { settings: override.settings } },
    generated: "prettier-copy",
  }));
}

function engineOverrideEntries(
  projectRoots: readonly string[],
): readonly Record<string, unknown>[] {
  return projectRoots.map((projectRoot) => ({
    files: [`${projectRoot}/**`],
    checks: { formatting: { engine: "project" } },
    generated: "prettier-engine",
  }));
}

/**
 * Ownership is decided exclusively by the authorship marker Zedbee wrote;
 * hand-authored entries that merely look similar are never touched.
 */
function isGeneratedOverrideEntry(entry: unknown): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    ((entry as Record<string, unknown>).generated === "prettier-copy" ||
      (entry as Record<string, unknown>).generated === "prettier-engine")
  );
}

/** An existing explicit engine or off choice survives repeat init untouched. */
function existingFormattingChoice(before: string | null): InitFormattingChoice {
  if (before === null) return "managed";
  const errors: ParseError[] = [];
  const parsed: unknown = parse(before, errors, { allowTrailingComma: true });
  if (errors.length > 0 || typeof parsed !== "object" || parsed === null) {
    return "managed";
  }
  const checks = (parsed as Record<string, unknown>).checks;
  if (typeof checks !== "object" || checks === null) return "managed";
  const formatting = (checks as Record<string, unknown>).formatting;
  if (formatting === "off") return "off";
  if (typeof formatting === "object" && formatting !== null) {
    const record = formatting as Record<string, unknown>;
    if (record.severity === "off") return "off";
    if (record.generated === "prettier-copy") return "copy";
    if (record.engine === "project") return "project";
  }
  const overrides = (parsed as Record<string, unknown>).overrides;
  if (
    Array.isArray(overrides) &&
    overrides.some((entry) => {
      if (typeof entry !== "object" || entry === null) return false;
      const record = entry as Record<string, unknown>;
      if (record.generated !== "prettier-engine") return false;
      const overrideChecks = record.checks;
      if (typeof overrideChecks !== "object" || overrideChecks === null) {
        return false;
      }
      const overrideFormatting = (overrideChecks as Record<string, unknown>)
        .formatting;
      return (
        typeof overrideFormatting === "object" &&
        overrideFormatting !== null &&
        (overrideFormatting as Record<string, unknown>).engine === "project"
      );
    })
  ) {
    return "project";
  }
  return "managed";
}

function defaultHookActivation(hook: ResolvedHookChoice): InitHookActivation {
  if (hook === "none") {
    return Object.freeze({
      status: "not-requested",
      message: "No commit hook integration was requested.",
    });
  }
  if (hook === "lefthook") {
    return Object.freeze({
      status: "pending",
      message:
        "Lefthook configuration will invoke Zedbee, but the Git hooks are not activated by initialization.",
      remediation:
        "After reviewing the project tooling, run lefthook install to activate both configured hooks.",
    });
  }
  if (hook === "simple-git-hooks") {
    return Object.freeze({
      status: "pending",
      message:
        "simple-git-hooks configuration will invoke Zedbee, but the Git hooks are not activated by initialization.",
      remediation:
        "After reviewing the project tooling, run npx --no-install simple-git-hooks to activate both configured hooks.",
    });
  }
  return Object.freeze({
    status: "active",
    message: `The proposed ${hook} pre-commit and pre-merge-commit hooks invoke Zedbee.`,
  });
}

const COMMON_CHECKS = new Set<CheckId>([
  "formatting",
  "lint",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "structuralSecurity",
  "secrets",
  "duplication",
  "deadCode",
]);
const PROFILE_CHECKS: Readonly<Record<ProfileId, ReadonlySet<CheckId>>> = {
  fast: new Set([
    "formatting",
    "lint",
    "cyclomaticComplexity",
    "readabilityComplexity",
    "structuralSecurity",
    "reactCorrectness",
    "reactAccessibility",
  ]),
  recommended: new Set([
    "formatting",
    "lint",
    "types",
    "cyclomaticComplexity",
    "readabilityComplexity",
    "structuralSecurity",
    "secrets",
    "reactCorrectness",
    "reactAccessibility",
  ]),
  thorough: new Set(CHECK_IDS),
};
const ENVIRONMENT_ORDER: readonly Environment[] = [
  "javascript",
  "typescript",
  "react",
  "react-dom",
  "ink",
  "next",
  "remix",
  "vitest",
  "jest",
  "testing-library",
];

export function initContentHash(contents: string): string {
  return createHash("sha256").update(contents, "utf8").digest("hex");
}

function terminalSafeLine(line: string): string {
  return line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character === "\t"
      ? character
      : `\\u${character.codePointAt(0)!.toString(16).padStart(4, "0")}`,
  );
}

export function exactFilePreview(
  relativePath: string,
  before: string | null,
  after: string,
): string {
  const previous = before ?? "";
  const beforeLines = previous.length === 0 ? [] : previous.split("\n");
  const afterLines = after.length === 0 ? [] : after.split("\n");
  return [
    `--- ${terminalSafeLine(relativePath)}`,
    `+++ ${terminalSafeLine(relativePath)}`,
    "@@ exact before / after @@",
    ...beforeLines.map((line) => `-${terminalSafeLine(line)}`),
    ...afterLines.map((line) => `+${terminalSafeLine(line)}`),
  ].join("\n");
}

export function initFileChange(
  relativePath: string,
  before: string | null,
  after: string,
  mode: number,
  absolutePath?: string,
): InitFileChange {
  return Object.freeze({
    relativePath,
    ...(absolutePath === undefined ? {} : { absolutePath }),
    before,
    after,
    beforeHash: before === null ? null : initContentHash(before),
    afterHash: initContentHash(after),
    diff: exactFilePreview(relativePath, before, after),
    mode,
  });
}

interface FormattingConfigInput {
  readonly choice: InitFormattingChoice;
  readonly imported?: InitFormattingImport;
  /** Nested project roots that receive generated engine overrides. */
  readonly projectRoots?: readonly string[];
  /** Whether the repository root itself runs the project engine. */
  readonly rootProject?: boolean;
}

function configContents(
  profile: ProfileId,
  before: string | null,
  checks: readonly CheckId[] | undefined,
  vulnerabilitiesEnabled: boolean,
  osvUnavailable: InitOsvUnavailable,
  formatting: FormattingConfigInput | undefined,
  schemaReference = "./node_modules/zedbee/schema/zedbee.schema.json",
  changedChecks?: readonly CheckId[],
  profileExplicit = true,
): string {
  const configuredChecks =
    checks === undefined
      ? undefined
      : Object.fromEntries(
          CHECK_IDS.map((check) => [
            check,
            checks.includes(check)
              ? check === "vulnerabilities"
                ? { severity: "error", onUnavailable: osvUnavailable }
                : "error"
              : "off",
          ]),
        );
  const initialChecks =
    configuredChecks ??
    (vulnerabilitiesEnabled
      ? { vulnerabilities: { onUnavailable: osvUnavailable } }
      : undefined);
  if (before === null) {
    const checksValue =
      formatting === undefined
        ? initialChecks
        : {
            ...(initialChecks ?? {}),
            formatting: formattingPolicyValue(
              formatting.choice,
              formatting.imported,
              formatting.rootProject ?? true,
              "error",
            ),
          };
    const overrideValues = [
      ...importedOverrideEntries(formatting?.imported),
      ...engineOverrideEntries(
        formatting?.choice === "project"
          ? (formatting?.projectRoots ?? [])
          : [],
      ),
    ];
    return `${JSON.stringify(
      {
        $schema: schemaReference,
        schemaVersion: 1,
        profile,
        ...(checksValue === undefined ? {} : { checks: checksValue }),
        ...(overrideValues.length === 0 ? {} : { overrides: overrideValues }),
        reporting: {
          agentGuidance: RECOMMENDED_AGENT_GUIDANCE,
        },
      },
      null,
      2,
    )}\n`;
  }
  const errors: ParseError[] = [];
  const parsed: unknown = parse(before, errors, { allowTrailingComma: true });
  if (
    errors.length > 0 ||
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed)
  ) {
    throw new Error(
      "Zedbee could not safely update the existing configuration.",
    );
  }
  const options = {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
  };
  let updated = before;
  updated = applyEdits(
    updated,
    modify(updated, ["$schema"], schemaReference, options),
  );
  updated = applyEdits(updated, modify(updated, ["schemaVersion"], 1, options));
  if (profileExplicit)
    updated = applyEdits(
      updated,
      modify(updated, ["profile"], profile, options),
    );
  if (checks !== undefined) {
    const existing =
      (parsed as { checks?: Record<string, unknown> }).checks ?? {};
    for (const id of changedChecks ?? CHECK_IDS) {
      const prior = existing[id];
      const selected = checks.includes(id);
      const isObject = typeof prior === "object" && prior !== null;
      const severity = isObject
        ? (prior as { severity?: unknown }).severity
        : prior;
      if (selected && (severity === "warn" || severity === "error")) continue;
      const path = isObject ? ["checks", id, "severity"] : ["checks", id];
      updated = applyEdits(
        updated,
        modify(updated, path, selected ? "error" : "off", options),
      );
    }
  }
  if (vulnerabilitiesEnabled) {
    const checksValue = parse(updated)?.checks;
    const existingVulnerability =
      typeof checksValue === "object" &&
      checksValue !== null &&
      !Array.isArray(checksValue)
        ? (checksValue as Record<string, unknown>).vulnerabilities
        : undefined;
    if (existingVulnerability !== "off") {
      const value =
        existingVulnerability === "error" || existingVulnerability === "warn"
          ? {
              severity: existingVulnerability,
              onUnavailable: osvUnavailable,
            }
          : osvUnavailable;
      const path =
        typeof value === "string"
          ? ["checks", "vulnerabilities", "onUnavailable"]
          : ["checks", "vulnerabilities"];
      updated = applyEdits(updated, modify(updated, path, value, options));
    }
  }
  if (formatting !== undefined) {
    updated = applyFormattingChoice(
      updated,
      parsed,
      {
        choice: formatting.choice,
        ...(formatting.imported === undefined
          ? {}
          : { imported: formatting.imported }),
        projectRoots: formatting.projectRoots ?? [],
        rootProject: formatting.rootProject ?? true,
      },
      options,
    );
  }
  return updated.endsWith("\n") ? updated : `${updated}\n`;
}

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

/** A plain object read from `value`, or `undefined` when it is not one. */
function asObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}

function existingFormattingState(
  root: Record<string, unknown>,
): ExistingFormattingState {
  const checksObject = asObject(root.checks) ?? {};
  const existing = checksObject.formatting;
  const existingObject = asObject(existing);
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

function managedFormattingValue(
  state: ExistingFormattingState,
  project: boolean,
): unknown {
  return state.generatedBySetup || state.object === undefined
    ? {
        severity: state.severity,
        engine: project ? "project" : "managed",
        ...whenField(state),
      }
    : { ...state.object, engine: project ? "project" : "managed" };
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

/**
 * Apply the formatting choice to the JSONC config string.
 */
function applyFormattingChoice(
  updated: string,
  parsed: unknown,
  formatting: FormattingConfigInput & {
    readonly projectRoots: readonly string[];
    readonly rootProject: boolean;
  },
  options: ModificationOptions,
): string {
  const root = parsed as Record<string, unknown>;
  const state = existingFormattingState(root);

  let next = updated;
  let generatedEntries: readonly Record<string, unknown>[];
  if (formatting.choice === "managed") {
    // "Use Zedbee defaults" restores the bundled default policy: settings
    // Zedbee copied are removed, hand-written settings survive untouched.
    next = applyEdits(
      next,
      modify(
        next,
        ["checks", "formatting"],
        managedFormattingValue(state, false),
        options,
      ),
    );
    generatedEntries = [];
  } else if (formatting.choice === "off") {
    next = applyEdits(
      next,
      modify(
        next,
        ["checks", "formatting"],
        offFormattingValue(state),
        options,
      ),
    );
    generatedEntries = [];
  } else if (formatting.choice === "project") {
    // Project mode cannot keep managed settings active anywhere they would
    // combine with a project engine, so the settings block is reset.
    next = applyEdits(
      next,
      modify(
        next,
        ["checks", "formatting"],
        projectFormattingValue(state, formatting.rootProject),
        options,
      ),
    );
    generatedEntries = engineOverrideEntries(formatting.projectRoots);
  } else {
    next = applyEdits(
      next,
      modify(
        next,
        ["checks", "formatting"],
        copyFormattingValue(state, formatting.imported),
        options,
      ),
    );
    generatedEntries = importedOverrideEntries(formatting.imported);
  }

  // Repeat setup replaces exactly the entries Zedbee generated and preserves
  // every unmarked, hand-authored override.
  const existingExclusions = Array.isArray(root.pathExclusions)
    ? root.pathExclusions
    : [];
  const userExclusions = existingExclusions.filter(
    (entry) => !isGeneratedOverrideEntry(entry),
  );
  const finalExclusions = [
    ...userExclusions,
    ...(formatting.choice === "copy"
      ? (formatting.imported?.pathExclusions ?? [])
      : []),
  ];
  if (existingExclusions.length > 0 || finalExclusions.length > 0) {
    next = applyEdits(
      next,
      modify(next, ["pathExclusions"], finalExclusions, options),
    );
  }
  return reconcileGeneratedOverrides(
    next,
    isGeneratedOverrideEntry,
    generatedEntries,
    options,
  );
}

function environments(
  inspection: RepositoryInspection,
): readonly Environment[] {
  const detected = new Set(
    inspection.workspaces.flatMap((workspace) => workspace.environments),
  );
  return Object.freeze(
    ENVIRONMENT_ORDER.filter((environment) => detected.has(environment)),
  );
}

function recommendedChecks(
  inspection: RepositoryInspection,
  detected: readonly Environment[],
  profile: ProfileId,
): readonly CheckId[] {
  const checks = new Set(COMMON_CHECKS);
  if (detected.includes("typescript")) checks.add("types");
  if (
    detected.some((environment) =>
      ["react", "react-dom", "ink", "next", "remix"].includes(environment),
    )
  ) {
    checks.add("reactCorrectness");
  }
  if (
    detected.some((environment) =>
      ["react-dom", "next", "remix"].includes(environment),
    )
  ) {
    checks.add("reactAccessibility");
  }
  if (inspection.workspaces.length > 1) checks.add("dependencyArchitecture");
  if (inspection.lockfiles.length > 0) checks.add("vulnerabilities");
  const profileChecks = PROFILE_CHECKS[profile];
  return Object.freeze(
    CHECK_IDS.filter((check) => checks.has(check) && profileChecks.has(check)),
  );
}

export function effectiveInitProfile(
  before: string | null,
  selected?: ProfileId,
): ProfileId {
  const prior = before === null ? undefined : parse(before)?.profile;
  return (
    selected ??
    (PROFILE_IDS.includes(prior) ? (prior as ProfileId) : "recommended")
  );
}

/** Prior `.zedbeerc.jsonc` checks map, or `{}` when there is no config. */
function existingCheckEntries(before: string | null): Record<string, unknown> {
  if (before === null) return {};
  const parsed: unknown = parse(before);
  const checks: unknown =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { checks?: unknown }).checks
      : undefined;
  if (typeof checks !== "object" || checks === null) return {};
  return checks as Record<string, unknown>;
}

/** The prior severity for a check, whether it was written as a string or object. */
function priorCheckSeverity(prior: unknown): unknown {
  if (typeof prior === "string") return prior;
  if (typeof prior === "object" && prior !== null) {
    return (prior as Record<string, unknown>).severity;
  }
  return undefined;
}

/** The prior `onUnavailable` mode for the vulnerabilities check. */
function priorOnUnavailable(
  entries: Record<string, unknown>,
): InitOsvUnavailable | undefined {
  const prior: unknown = entries.vulnerabilities;
  if (typeof prior !== "object" || prior === null) return undefined;
  const onUnavailable: unknown = (prior as Record<string, unknown>)
    .onUnavailable;
  if (onUnavailable === "block" || onUnavailable === "warn")
    return onUnavailable;
  return undefined;
}

function selectChecksForInit(
  options: CreateInitProposalOptions,
  existingChecks: Record<string, unknown>,
  recommended: readonly CheckId[],
): readonly CheckId[] {
  return Object.freeze(
    CHECK_IDS.filter((id) => {
      if (options.checks !== undefined) return options.checks.includes(id);
      const severity = priorCheckSeverity(existingChecks[id]);
      if (severity === "off") return false;
      return (
        severity === "warn" || severity === "error" || recommended.includes(id)
      );
    }),
  );
}

function formattingConfigForInit(
  options: CreateInitProposalOptions,
): FormattingConfigInput | undefined {
  if (options.formatting === undefined) return undefined;
  return {
    choice: options.formatting,
    ...(options.formattingImport === undefined
      ? {}
      : { imported: options.formattingImport }),
    ...(options.formatting === "project"
      ? {
          projectRoots: options.formattingProjectRoots ?? [],
          rootProject: options.formattingRootProject ?? true,
        }
      : {}),
  };
}

function applyFormattingScopeEdits(
  config: InitFileChange,
  options: CreateInitProposalOptions,
): InitFileChange {
  if (options.formattingScope === undefined) return config;
  const roots = options.formattingScopeRoots ?? [];
  const after = reconcileGeneratedOverrides(
    config.after,
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as Record<string, unknown>).generated === "prettier-scope",
    options.formattingScope === "projects" &&
      roots.length > 0 &&
      !roots.includes(".")
      ? [
          {
            files: ["**"],
            excludeFiles: roots.map((root) => `${root}/**`),
            checks: { formatting: "off" },
            generated: "prettier-scope",
          },
        ]
      : [],
    INIT_JSONC_EDIT_OPTIONS,
  );
  if (after === config.after) return config;
  return initFileChange(config.relativePath, config.before, after, config.mode);
}

function applyDiagnosticMessageEdits(
  config: InitFileChange,
  options: CreateInitProposalOptions,
): InitFileChange {
  if (options.diagnosticMessages === undefined) return config;
  let after = applyEdits(
    config.after,
    modify(
      config.after,
      ["reporting", "diagnosticMessages"],
      options.diagnosticMessages,
      INIT_JSONC_EDIT_OPTIONS,
    ),
  );
  if (options.diagnosticMessages === "source-free")
    after = applyEdits(
      after,
      modify(after, ["reporting", "sourceExcerpts"], "never", {
        formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
      }),
    );
  return initFileChange(config.relativePath, config.before, after, config.mode);
}

function initLimitations(
  options: CreateInitProposalOptions,
  hookActivation: InitHookActivation,
  eslintSetup: {
    engine: "managed" | "project";
    conflicts: readonly string[];
  },
): readonly string[] {
  return Object.freeze([
    "Recommendations are based on inspected manifests, source extensions, workspaces, and lockfiles; review the exact proposal before applying it.",
    "Setup writes are reviewed before applying; selecting an installation folder first uses that project’s package manager.",
    "Commit checks and zedbee checks read staged configuration. Stage .zedbeerc.jsonc and other generated setup files before checking or committing.",
    "Generated hooks use the project installation of Zedbee, which must remain installed. Existing hook commands are preserved; disable overlapping Zedbee checks if they are already handled by your hook.",
    ...(hookActivation.status === "pending" &&
    hookActivation.remediation !== undefined
      ? [hookActivation.remediation]
      : []),
    ...(options.formattingImport?.limitations ?? []),
    ...(eslintSetup.engine === "project"
      ? [PROJECT_ESLINT_DISCLOSURE, ...eslintSetup.conflicts]
      : []),
  ]);
}

function initProposalFiles(
  config: InitFileChange,
  options: CreateInitProposalOptions,
): readonly InitFileChange[] {
  return Object.freeze([
    config,
    ...(options.hookChange === undefined ? [] : [options.hookChange]),
    ...(options.hookChanges ?? []),
    ...(options.workflow === "github" && options.workflowChange !== undefined
      ? [options.workflowChange]
      : []),
  ]);
}

export function createInitProposal(
  inspection: RepositoryInspection,
  options: CreateInitProposalOptions,
): InitProposal {
  const detected = environments(inspection);
  const before = options.configBefore ?? null;
  const existingChecks = existingCheckEntries(before);
  const profile = effectiveInitProfile(before, options.profile);
  const recommended = recommendedChecks(inspection, detected, profile);
  const selectedChecks = selectChecksForInit(
    options,
    existingChecks,
    recommended,
  );
  const vulnerabilityScanningAvailable = inspection.lockfiles.length > 0;
  const vulnerabilitiesEnabled =
    vulnerabilityScanningAvailable &&
    selectedChecks.includes("vulnerabilities");
  const osvUnavailable =
    options.osvUnavailable ?? priorOnUnavailable(existingChecks) ?? "block";
  // Repeat init preserves an existing explicit engine choice unless the user
  // selects a different one, so the preview never misstates current policy.
  const formattingChoice: InitFormattingChoice =
    options.formatting ?? existingFormattingChoice(before);
  const formattingConfig = formattingConfigForInit(options);
  let config = initFileChange(
    ".zedbeerc.jsonc",
    before,
    configContents(
      profile,
      before,
      options.checks,
      vulnerabilitiesEnabled,
      osvUnavailable,
      formattingConfig,
      options.schemaReference,
      options.changedChecks,
      options.profile !== undefined,
    ),
    0o644,
  );
  config = applyFormattingScopeEdits(config, options);
  const eslintSetup = configureInitEslint(
    config.after,
    before,
    inspection,
    options,
  );
  if (eslintSetup.after !== config.after) {
    config = initFileChange(
      config.relativePath,
      config.before,
      eslintSetup.after,
      config.mode,
    );
  }
  config = applyDiagnosticMessageEdits(config, options);
  const diagnosticMessages =
    (
      parse(config.after) as {
        reporting?: { diagnosticMessages?: "contextual" | "source-free" };
      }
    ).reporting?.diagnosticMessages ?? "contextual";
  const hook: ResolvedHookChoice =
    options.hook === "auto"
      ? "none"
      : options.hook === "tracked" || options.hook === "repository"
        ? "husky"
        : options.hook;
  const hookActivation = options.hookActivation ?? defaultHookActivation(hook);
  const files = initProposalFiles(config, options);
  return Object.freeze({
    repositoryRoot: options.repositoryRoot,
    ...(options.workflow === undefined ? {} : { workflow: options.workflow }),
    ...(options.workflowAvailable === undefined
      ? {}
      : { workflowAvailable: options.workflowAvailable }),
    ...(options.workflowMessage === undefined
      ? {}
      : { workflowMessage: options.workflowMessage }),
    profile,
    hook,
    hookActivation,
    ...(options.hooksPathChange === undefined
      ? {}
      : { hooksPathChange: options.hooksPathChange }),
    detectedEnvironments: detected,
    recommendedChecks: selectedChecks,
    vulnerabilityScanningAvailable,
    osvUnavailable,
    networkChecks: !vulnerabilitiesEnabled
      ? Object.freeze([])
      : Object.freeze([
          Object.freeze({
            id: "vulnerabilities" as const,
            usesNetwork: true,
            onUnavailable: osvUnavailable,
            disclosure: OSV_NETWORK_DISCLOSURE,
          }),
        ]),
    limitations: initLimitations(options, hookActivation, eslintSetup),
    diagnosticMessages,
    eslintEngine: eslintSetup.engine,
    eslintConflicts: eslintSetup.conflicts,
    projectEslintMessages: eslintSetup.messages,
    projectEslintTrustRoots: eslintSetup.roots,
    ...(options.projectEslintTrustConfirmed === true
      ? { projectEslintTrustConfirmed: true }
      : {}),
    ...(options.projectEslintMessagesConfirmed === true
      ? { projectEslintMessagesConfirmed: true }
      : {}),
    formatting: formattingChoice,
    ...(options.formattingScope === undefined
      ? {}
      : {
          formattingScope: options.formattingScope,
          formattingScopeRoots: options.formattingScopeRoots ?? [],
        }),
    ...(options.formattingImport === undefined
      ? {}
      : { formattingImport: options.formattingImport }),
    ...(options.formattingDetection === undefined
      ? {}
      : {
          formattingDetection: Object.freeze(
            options.formattingDetection.map((entry) =>
              Object.freeze({ ...entry }),
            ),
          ),
        }),
    ...(formattingChoice === "project" &&
    options.projectPrettierTrustRoots !== undefined &&
    options.projectPrettierTrustRoots.length > 0
      ? { projectPrettierTrustRoots: options.projectPrettierTrustRoots }
      : {}),
    ...(formattingChoice === "project" &&
    options.projectPrettierTrustRoots !== undefined &&
    options.projectPrettierTrustRoots.length > 0 &&
    options.projectPrettierTrustConfirmed === true
      ? { projectPrettierTrustConfirmed: true }
      : {}),
    ...((formattingChoice === "managed" || formattingChoice === "off") &&
    options.projectPrettierRevokeRoots !== undefined &&
    options.projectPrettierRevokeRoots.length > 0
      ? { projectPrettierRevokeRoots: options.projectPrettierRevokeRoots }
      : {}),
    ...(options.executableEvaluatedConfigs === undefined
      ? {}
      : {
          executableEvaluatedConfigs: Object.freeze([
            ...options.executableEvaluatedConfigs,
          ]),
        }),
    files,
  });
}
