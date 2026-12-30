import { Environment } from "../../settings/environment.js";
import { displayRepositoryPath } from "../../shared/display-text.js";
import {
  PYTHON_CHECKS,
  PYTHON_TARGET_ID,
} from "../../checks/python/adapters.js";
import pythonPins from "../../checks/python/pins.json" with { type: "json" };
import { metadataSizeFailure } from "../../project/metadata-limit.js";
import { AnalysisSessionCleanupError } from "../../scan/analysis-failure.js";
import { cleanupFailureDetails } from "../../fixes/presentation.js";
import {
  deliverDashboard,
  useStaticDashboard,
} from "../../reports/static-dashboard.js";
import { executionClassFor } from "../../checks/contract/applicability.js";
import { configurationTextLines } from "../../checks/contract/configuration-presentation.js";
import type {
  CheckConfigurationDescription,
  CheckDescription,
  EffectiveSettingDescription,
} from "../../checks/contract/description.js";
import { loadConfigFromIndex } from "../../configuration/load-config.js";
import {
  CHECK_IDS,
  type CheckId,
  type ResolvedCheckPolicy,
  type ResolvedCheckPolicyPatch,
  type ResolvedConfig,
} from "../../configuration/schema.js";
import { compareCodeUnits } from "../../shared/compare.js";
import { GitClient } from "../../git/client.js";
import { captureSelectedIndexComparison } from "../../git/comparison/selected.js";
import { SnapshotConstructionCleanupError } from "../../git/snapshot/construction-error.js";
import { SnapshotError } from "../../git/snapshot/path.js";
import { validateReportableSnapshotPath } from "../../git/snapshot/path.js";
import { opaqueTemporaryReportPath } from "../../reports/report-path.js";
import {
  inspectProjectPrettierDiscovery,
  discoverProjectPrettier,
} from "../../setup/prettier/discovery.js";
import {
  immutableConfigurationSnapshot,
  isConfigurableRuleCheckId,
  managedPolicyScalarKeys,
  managedSettingDefinition,
} from "../../configuration/settings-registry.js";
import type { SettingOrigin } from "../../configuration/settings-definition.js";
import {
  terminalColorEnabled,
  terminalText,
} from "../../terminal/text/style.js";
import { CATALOG, describeManagedEngine } from "./catalog.js";
import {
  inspectConfiguredChecks,
  type SelectedCheckApplicability,
} from "./inspection.js";

export type {
  CheckApplicabilityDescription,
  CheckConfigurationDescription,
  CheckDescription,
  EffectiveSettingDescription,
} from "../../checks/contract/description.js";

export type ChecksOutputFormat = "auto" | "text" | "json";

export interface ChecksCommandOptions {
  readonly cwd: string;
  readonly format: ChecksOutputFormat;
  readonly color: boolean;
  readonly configPath?: string;
}

export interface ChecksCommandIO {
  readonly stdoutIsTTY: boolean;
  readonly width: number;
  readonly env: Record<string, string | undefined>;
  writeStdout(value: string): void;
  writeStderr(value: string): void;
}

export interface ChecksCommandResult {
  readonly exitCode: 0 | 2;
  readonly checks: readonly CheckDescription[];
}

export interface ChecksCommandDependencies {
  resolveRepositoryRoot(cwd: string): Promise<string>;
  loadConfig(
    repositoryRoot: string,
    configPath: string | undefined,
    git: GitClient,
  ): Promise<ResolvedConfig>;
  inspectChecks(
    repositoryRoot: string,
    config: ResolvedConfig,
    git: GitClient,
  ): Promise<SelectedCheckApplicability>;
  captureIndexComparison?: typeof captureSelectedIndexComparison;
  discoverProjectPrettier?: typeof discoverProjectPrettier;
  renderDashboard?(
    checks: readonly CheckDescription[],
    options: { readonly width: number; readonly color: boolean },
  ): Promise<void>;
}

const DEFAULT_DEPENDENCIES: ChecksCommandDependencies = {
  async resolveRepositoryRoot(cwd) {
    return (await new GitClient(cwd).run(["rev-parse", "--show-toplevel"]))
      .stdout;
  },
  loadConfig: (repositoryRoot, configPath, git) =>
    loadConfigFromIndex(repositoryRoot, git, configPath),
  inspectChecks: inspectConfiguredChecks,
  captureIndexComparison: captureSelectedIndexComparison,
};

async function inspectSelectedChecks(
  repositoryRoot: string,
  configPath: string | undefined,
  dependencies: ChecksCommandDependencies,
) {
  const bootstrap = new GitClient(repositoryRoot);
  const selected = await dependencies.captureIndexComparison?.(bootstrap);
  try {
    const git = selected?.bind(bootstrap) ?? bootstrap;
    const config = await dependencies.loadConfig(
      repositoryRoot,
      configPath,
      git,
    );
    const applicability = await dependencies.inspectChecks(
      repositoryRoot,
      config,
      git,
    );
    return { config, applicability };
  } finally {
    await selected?.cleanup();
  }
}

async function renderDashboard(
  checks: readonly CheckDescription[],
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  const { runInkChecks } = await import("./dashboard.js");
  await runInkChecks(checks, options);
}

function orderedRecord<T>(
  entries: readonly (readonly [string, T])[],
  preserveOrder = false,
) {
  const orderedEntries = preserveOrder
    ? entries
    : [...entries].sort(([left], [right]) => compareCodeUnits(left, right));
  return Object.freeze(Object.fromEntries(orderedEntries)) as Readonly<
    Record<string, T>
  >;
}

function repositoryValueSource(
  origin: SettingOrigin | undefined,
): EffectiveSettingDescription["source"] {
  return origin?.kind === "repository" ? "repository" : "profile";
}

function configurationValueSnapshot(value: unknown): unknown {
  return immutableConfigurationSnapshot(value);
}

function ruleValueEntries(
  rules: Readonly<Record<string, unknown>>,
): [string, unknown][] {
  return Object.keys(rules)
    .sort(compareCodeUnits)
    .map((key) => [`rules.${key}`, rules[key]]);
}

function policyValueEntries(
  checkId: CheckId,
  policy: ResolvedCheckPolicy,
): readonly (readonly [string, unknown])[] {
  const entries: [string, unknown][] = [];
  for (const key of managedPolicyScalarKeys(checkId)) {
    if (key in policy) {
      entries.push([key, policy[key as keyof ResolvedCheckPolicy]]);
    }
  }
  if ("settings" in policy) {
    const settings = policy.settings as Readonly<Record<string, unknown>>;
    const definition = managedSettingDefinition(checkId);
    const settingKeys =
      definition === undefined ? [] : Object.keys(definition.describe);
    for (const key of settingKeys) {
      if (settings[key] !== undefined)
        entries.push([`settings.${key}`, settings[key]]);
    }
  }
  if ("rules" in policy && isConfigurableRuleCheckId(checkId)) {
    entries.push(...ruleValueEntries(policy.rules));
  }
  return entries;
}

function patchValueEntries(
  checkId: CheckId,
  patch: ResolvedCheckPolicyPatch,
): readonly (readonly [string, unknown])[] {
  const entries: [string, unknown][] = [];
  for (const key of ["severity", "when", ...managedPolicyScalarKeys(checkId)]) {
    if (key in patch) {
      entries.push([key, patch[key as keyof ResolvedCheckPolicyPatch]]);
    }
  }
  if (patch.settings !== undefined) {
    for (const key of Object.keys(patch.settings).sort(compareCodeUnits)) {
      entries.push([
        `settings.${key}`,
        (patch.settings as Readonly<Record<string, unknown>>)[key],
      ]);
    }
  }
  if (patch.rules !== undefined && isConfigurableRuleCheckId(checkId)) {
    entries.push(...ruleValueEntries(patch.rules));
  }
  return entries;
}

function describeConfiguration(
  checkId: CheckId,
  config: ResolvedConfig,
): CheckConfigurationDescription {
  const values = orderedRecord(
    policyValueEntries(checkId, config.checks[checkId]).map(([key, value]) => {
      const source = repositoryValueSource(
        config.configurationOrigins[checkId][key],
      );
      return [
        key,
        Object.freeze({
          value: configurationValueSnapshot(value),
          source,
          customized: source === "repository",
        }),
      ] as const;
    }),
    checkId === "formatting",
  );
  const overrides = Object.freeze(
    config.overrides
      .map((override) => {
        const patch = override.checks[checkId];
        if (patch === undefined) return undefined;
        return Object.freeze({
          files: Object.freeze([...override.files]),
          ...(override.excludeFiles === undefined
            ? {}
            : { excludeFiles: Object.freeze([...override.excludeFiles]) }),
          values: orderedRecord(
            patchValueEntries(checkId, patch).map(([key, value]) => [
              key,
              configurationValueSnapshot(value),
            ]),
          ),
        });
      })
      .filter(
        (
          override,
        ): override is Readonly<{
          readonly files: readonly string[];
          readonly excludeFiles?: readonly string[];
          readonly values: Readonly<Record<string, unknown>>;
        }> => override !== undefined,
      ),
  );
  return Object.freeze({
    customized:
      Object.values(values).some(({ customized }) => customized) ||
      overrides.length > 0,
    values,
    overrides,
  });
}

function renderText(result: ChecksCommandResult, color: boolean): string {
  return `${result.checks
    .map((check) => {
      const targets =
        check.targets.length === 0 ? "none" : check.targets.join(", ");
      const configurationLines = configurationTextLines(
        check.configuration,
        check.id === "formatting" ? "settings." : undefined,
      )
        .map((line) => `  ${line}`)
        .join("\n");
      const header = terminalText(check.id, "primary", color);
      const body = [
        terminalText(`  ${check.description}`, "secondary", color),
        terminalText(`  Limitation: ${check.limitation}`, "secondary", color),
        terminalText(
          `  [${check.severity}/${check.timing}] ${check.applicability}; ${check.executionClass}; targets: ${targets}; engine: ${check.engine.name} ${check.engine.version} (${check.engine.license}); network: ${check.network}`,
          "secondary",
          color,
        ),
        ...(check.effectiveEngines !== undefined &&
        check.effectiveEngines.length > 1
          ? check.effectiveEngines.map((engine) =>
              terminalText(
                `  Engine scope ${engine.projectRoot}: ${engine.name} ${engine.version} (${engine.license})`,
                "secondary",
                color,
              ),
            )
          : []),
        ...configurationLines
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => terminalText(line, "secondary", color)),
        ...(check.automaticFix === undefined
          ? []
          : [
              terminalText(
                `  Automatic fix: ${check.automaticFix}`,
                "secondary",
                color,
              ),
            ]),
        ...(check.uncoveredPaths?.length
          ? [
              terminalText(
                `  Uncovered paths: ${check.uncoveredPaths.join(", ")}`,
                "reason",
                color,
              ),
            ]
          : []),
        ...(check.unownedPaths?.length
          ? [
              terminalText(
                `  Skipped without project owner: ${check.unownedPaths.map(displayRepositoryPath).join(", ")}`,
                "reason",
                color,
              ),
            ]
          : []),
        ...(check.reason === undefined
          ? []
          : [terminalText(`  Reason: ${check.reason}`, "reason", color)]),
      ];
      return [header, ...body].join("\n");
    })
    .join("\n\n")}\n`;
}

type EffectiveEngines = NonNullable<CheckDescription["effectiveEngines"]>;

/** The formatting engines the selected files use, and how to summarize them. */
interface FormattingEngines {
  readonly usesProject: boolean;
  readonly discoveryFailed: boolean;
  readonly effective: EffectiveEngines;
  readonly summary: CheckDescription["engine"];
}

/** What describing each check needs. */
interface ChecksDescriptionContext {
  readonly config: ResolvedConfig;
  readonly applicability: SelectedCheckApplicability;
  /** Installed package versions already read, by package name. */
  readonly engineVersions: Map<string, string>;
  readonly formatting: FormattingEngines;
  readonly lintUsesProject: boolean;
}

/** Whether the root policy or any override selects this engine. */
function configuresEngine(
  config: ResolvedConfig,
  checkId: "formatting" | "lint",
  engine: "managed" | "project",
): boolean {
  return (
    config.checks[checkId].engine === engine ||
    config.overrides.some(
      (override) => override.checks[checkId]?.engine === engine,
    )
  );
}

function summarizeFormattingEngines(
  effectiveFormattingEngines: EffectiveEngines,
  engineVersions: Map<string, string>,
): CheckDescription["engine"] {
  return effectiveFormattingEngines.length === 0
    ? describeManagedEngine("formatting", engineVersions)
    : effectiveFormattingEngines.length === 1
      ? Object.freeze({
          name: effectiveFormattingEngines[0]!.name,
          version: effectiveFormattingEngines[0]!.version,
          license: effectiveFormattingEngines[0]!.license,
        })
      : Object.freeze({
          name: "Mixed Prettier engines",
          version: `${effectiveFormattingEngines.length} configurations`,
          license: "mixed",
        });
}

async function resolveFormattingEngines(
  repositoryRoot: string,
  config: ResolvedConfig,
  selectedFormatting: SelectedCheckApplicability["selectedFormatting"],
  engineVersions: Map<string, string>,
  dependencies: ChecksCommandDependencies,
): Promise<FormattingEngines> {
  const formattingUsesProject =
    selectedFormatting === undefined
      ? configuresEngine(config, "formatting", "project")
      : selectedFormatting.projects.length > 0;
  const discovery =
    formattingUsesProject && selectedFormatting === undefined
      ? await inspectProjectPrettierDiscovery(
          repositoryRoot,
          dependencies.discoverProjectPrettier,
        )
      : undefined;
  const discoveredProjectPrettier =
    selectedFormatting?.projects ?? discovery?.entries ?? [];
  const formattingUsesManaged =
    selectedFormatting?.managed ??
    configuresEngine(config, "formatting", "managed");
  const effectiveFormattingEngines = Object.freeze([
    ...(formattingUsesManaged
      ? [
          Object.freeze({
            kind: "managed" as const,
            projectRoot: ".",
            ...describeManagedEngine("formatting", engineVersions),
          }),
        ]
      : []),
    ...discoveredProjectPrettier.map((entry) =>
      Object.freeze({
        kind: "project" as const,
        projectRoot: entry.projectRoot,
        name: "Project Prettier",
        version: entry.version ?? entry.status,
        license: "project-installed",
      }),
    ),
    ...(formattingUsesProject && discoveredProjectPrettier.length === 0
      ? [
          Object.freeze({
            kind: "project" as const,
            projectRoot: ".",
            name: "Project Prettier",
            version: discovery?.status === "failed" ? "unavailable" : "missing",
            license: "project-installed",
          }),
        ]
      : []),
  ]);
  return {
    usesProject: formattingUsesProject,
    discoveryFailed: discovery?.status === "failed",
    effective: effectiveFormattingEngines,
    summary: summarizeFormattingEngines(
      effectiveFormattingEngines,
      engineVersions,
    ),
  };
}

/** Which analyzers run for a check: its native one, the Python one, or both. */
interface SelectedAnalyzers {
  readonly python: boolean;
  readonly native: boolean;
}

function describeEngine(
  id: CheckId,
  selected: SelectedAnalyzers,
  { formatting, engineVersions }: ChecksDescriptionContext,
): CheckDescription["engine"] {
  const nativeEngine =
    id === "formatting"
      ? formatting.summary
      : describeManagedEngine(id, engineVersions);
  if (!selected.python) return nativeEngine;
  const pythonEngine =
    id === "readabilityComplexity"
      ? {
          name: "Lezer Python",
          version: pythonPins.parserInputs["@lezer/python"],
        }
      : { name: "Ruff", version: pythonPins.ruffVersion };
  return selected.native
    ? {
        name: `${nativeEngine.name} + ${pythonEngine.name}`,
        version: `${nativeEngine.version} / ${pythonEngine.version}`,
        license: "mixed",
      }
    : { ...pythonEngine, license: "MIT" };
}

function describeEffectiveFormattingEngines(
  selected: SelectedAnalyzers,
  effective: EffectiveEngines,
): EffectiveEngines {
  return selected.python
    ? [
        ...(selected.native ? effective : []),
        {
          kind: "managed" as const,
          projectRoot: PYTHON_TARGET_ID,
          name: "Ruff",
          version: pythonPins.ruffVersion,
          license: "MIT",
        },
      ]
    : effective;
}

function describeLimitation(
  id: CheckId,
  selected: SelectedAnalyzers,
  { formatting, lintUsesProject }: ChecksDescriptionContext,
): string {
  const { limitation } = CATALOG[id];
  if (id === "lint" && lintUsesProject)
    return "Uses project ESLint configuration in selected workspaces under explicit trust; other workspaces retain managed rules. Project-rule automatic fixes are unavailable.";
  if (id !== "formatting") return limitation;
  if (selected.python)
    return `${formatting.usesProject && selected.native ? "Uses the project's installed Prettier, native configuration, and plugins under explicit trust. " : ""}${limitation} Python formatting fixes are not available through zedbee fix.`;
  if (formatting.discoveryFailed)
    return "Project Prettier setup could not be inspected. Check workspace manifests and file permissions.";
  if (formatting.usesProject)
    return "Uses the project's installed Prettier, native configuration, and plugins under explicit trust.";
  return limitation;
}

function describeCheck(
  id: CheckId,
  context: ChecksDescriptionContext,
): CheckDescription {
  const { config, applicability, formatting } = context;
  const runtime = applicability.get(id) ?? {
    applicable: false,
    targets: [],
    executionClass: executionClassFor(id),
    reason: "Check applicability was not reported.",
  };
  const policy = config.checks[id];
  const selected: SelectedAnalyzers = {
    python:
      runtime.targets.includes(PYTHON_TARGET_ID) &&
      PYTHON_CHECKS.some((check) => check === id),
    native: runtime.targets.some((target) => target !== PYTHON_TARGET_ID),
  };
  return Object.freeze({
    id,
    description: selected.python
      ? `${CATALOG[id].description} Also checks selected Python files.`
      : CATALOG[id].description,
    severity: policy.severity,
    timing: policy.when,
    applicability:
      runtime.incomplete || runtime.uncoveredPaths?.length
        ? "incomplete"
        : runtime.applicable
          ? "applicable"
          : "not-applicable",
    ...(runtime.uncoveredPaths?.length
      ? { uncoveredPaths: Object.freeze([...runtime.uncoveredPaths]) }
      : {}),
    ...(runtime.unownedPaths?.length
      ? { unownedPaths: Object.freeze([...runtime.unownedPaths]) }
      : {}),
    targets: Object.freeze([...runtime.targets]),
    executionClass: runtime.executionClass,
    network: id !== "vulnerabilities" ? "none" : "online-package-metadata-only",
    engine: describeEngine(id, selected, context),
    ...(id === "formatting"
      ? {
          effectiveEngines: describeEffectiveFormattingEngines(
            selected,
            formatting.effective,
          ),
        }
      : {}),
    limitation: describeLimitation(id, selected, context),
    ...(CATALOG[id].automaticFix === undefined ||
    (selected.python && !selected.native)
      ? {}
      : { automaticFix: CATALOG[id].automaticFix }),
    configuration: describeConfiguration(id, config),
    ...(runtime.reason === undefined ? {} : { reason: runtime.reason }),
  });
}

async function writeChecks(
  result: ChecksCommandResult,
  options: ChecksCommandOptions,
  io: ChecksCommandIO,
  dependencies: ChecksCommandDependencies,
): Promise<void> {
  const writeText = () =>
    io.writeStdout(
      renderText(
        result,
        terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
      ),
    );
  if (options.format === "json") {
    io.writeStdout(JSON.stringify(result, null, 2) + "\n");
  } else if (useStaticDashboard(options.format, io)) {
    await deliverDashboard(
      () =>
        (dependencies.renderDashboard ?? renderDashboard)(result.checks, {
          width: io.width,
          color: options.color && !new Environment(io.env).noColor,
        }),
      writeText,
    );
  } else writeText();
}

function reportSnapshotConstructionFailure(
  error: SnapshotConstructionCleanupError,
  io: ChecksCommandIO,
): void {
  io.writeStderr(
    "Zedbee snapshot construction and cleanup both failed. Check temporary-directory permissions before retrying.\n",
  );
  try {
    const path = validateReportableSnapshotPath(error.temporaryPath ?? "");
    io.writeStderr(`Retained snapshot: ${opaqueTemporaryReportPath(path)}\n`);
  } catch {
    // Only report a path which can still be verified as managed.
  }
}

function reportSessionCleanupFailure(
  error: AnalysisSessionCleanupError,
  io: ChecksCommandIO,
): void {
  if (error.primaryFailure !== undefined) {
    io.writeStderr(`${error.primaryFailure.message}\n`);
    if (error.primaryFailure.path !== undefined)
      io.writeStderr(`Path: ${error.primaryFailure.path}\n`);
    io.writeStderr(`${error.primaryFailure.remediation}\n`);
  }
  const details = cleanupFailureDetails(error);
  io.writeStderr(`${details.message}\n`);
  if (details.path !== undefined)
    io.writeStderr(
      `Retained snapshot: ${opaqueTemporaryReportPath(details.path)}\n`,
    );
  io.writeStderr("Check temporary-directory permissions before retrying.\n");
}

function reportChecksFailure(error: unknown, io: ChecksCommandIO): void {
  io.writeStderr("Zedbee could not describe the configured checks.\n");
  if (error instanceof SnapshotConstructionCleanupError) {
    reportSnapshotConstructionFailure(error, io);
  } else if (error instanceof AnalysisSessionCleanupError) {
    reportSessionCleanupFailure(error, io);
  } else if (error instanceof SnapshotError) {
    io.writeStderr(
      `Snapshot operation failed (${error.code}). Check the selected index and temporary-directory permissions.\n`,
    );
  } else {
    const sizeFailure = metadataSizeFailure(error);
    if (sizeFailure !== undefined) {
      io.writeStderr(`${sizeFailure.message}\n`);
      if (sizeFailure.path !== undefined)
        io.writeStderr(`Path: ${sizeFailure.path}\n`);
      io.writeStderr(`${sizeFailure.remediation}\n`);
    }
  }
}

export async function executeChecksCommand(
  options: ChecksCommandOptions,
  io: ChecksCommandIO,
  dependencies: ChecksCommandDependencies = DEFAULT_DEPENDENCIES,
): Promise<ChecksCommandResult> {
  try {
    const repositoryRoot = await dependencies.resolveRepositoryRoot(
      options.cwd,
    );
    const { config, applicability } = await inspectSelectedChecks(
      repositoryRoot,
      options.configPath,
      dependencies,
    );
    const engineVersions = new Map<string, string>();
    const context: ChecksDescriptionContext = {
      config,
      applicability,
      engineVersions,
      formatting: await resolveFormattingEngines(
        repositoryRoot,
        config,
        applicability.selectedFormatting,
        engineVersions,
        dependencies,
      ),
      lintUsesProject: configuresEngine(config, "lint", "project"),
    };
    const checks = Object.freeze(
      CHECK_IDS.map((id) => describeCheck(id, context)),
    );
    const result = Object.freeze({ exitCode: 0 as const, checks });
    await writeChecks(result, options, io, dependencies);
    return result;
  } catch (error) {
    reportChecksFailure(error, io);
    return Object.freeze({ exitCode: 2, checks: Object.freeze([]) });
  }
}
