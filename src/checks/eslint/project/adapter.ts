import { joinSnapshotReaders } from "../../../git/snapshot/work.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../../catalog/supported-eslint-version.js";
import { loadConfig } from "../../../configuration/load-config.js";
import { CONFIG_FILENAME } from "../../../configuration/selection-path.js";
import { resolveConfig } from "../../../configuration/profiles.js";
import { resolveWorkspaceLintPolicy } from "../../../configuration/target-policy.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { relative, dirname, join, resolve } from "node:path";
import { access, realpath } from "node:fs/promises";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../../contract/adapter.js";
import { CheckIncompleteError } from "../../results/incomplete-error.js";
import { pairLocationObservations } from "../../../findings/attribution/pair-locations.js";
import { convertProjectEslintDiagnostic } from "./diagnostics.js";
import { runProjectEslint } from "./engine.js";
import {
  requireProjectEslintTrust,
  projectEslintSourceMessagesAllowed,
} from "./trust.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintResult,
} from "./types.js";
import { ESLINT_CONFIG_FILE_NAMES } from "./config-files.js";
import {
  createProjectEslintInstallationResolver,
  readBoundedJsonObject,
} from "./installation.js";
import type { EslintAnalysis, Observation } from "../../../findings/types.js";
import { renamedPaths } from "../../../findings/attribution/source-moves.js";
import { MANAGED_SOURCE_PATH } from "../../../project/source-paths.js";
import { coverageEvidence } from "../../../findings/coverage-evidence.js";
import { selectedChangedPaths } from "../../project/changed-file-paths.js";
import { projectLintScopeIsNarrow } from "./scope.js";
import { canonicalizeSnapshotRoot } from "../../../project/snapshot-root.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import { readContainedFile } from "../../../project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../project/capture-snapshot-registry.js";

async function readSources(
  root: string,
  files: readonly string[],
): Promise<Record<string, string>> {
  const sources: Record<string, string> = {};
  if (files.length === 0) return sources;
  const registry = await captureSnapshotRegistry(
    await canonicalizeSnapshotRoot(root),
    files,
  );
  const reads = await joinSnapshotReaders(
    files.map(async (file) => ({
      file,
      text: await readContainedFile(registry, file),
    })),
  );
  for (const { file, text } of reads) sources[file] = text;
  return sources;
}

const LINTABLE_SOURCE = MANAGED_SOURCE_PATH;

const PROJECT_ESLINT_REMEDIATION = `Verify the selected project's ESLint ${SUPPORTED_PROJECT_ESLINT_VERSION} installation, npm lockfile, supported flat configuration, and explicit ESLint trust. Run zedbee doctor for setup details. No managed fallback was used.`;

function projectEslintIncomplete(error: unknown): CheckIncompleteError {
  return new CheckIncompleteError(
    error instanceof ProjectEslintFailureError
      ? {
          code: error.code,
          message: error.message,
          remediation: PROJECT_ESLINT_REMEDIATION,
        }
      : {
          code: "PROJECT_ESLINT_ANALYSIS_FAILED",
          message:
            "Project ESLint could not complete analysis of the captured configuration and source.",
          remediation: PROJECT_ESLINT_REMEDIATION,
        },
  );
}

type PairingSourcesInput = {
  readonly baselineDir: string;
  readonly targetDir: string;
  readonly baselineFiles: readonly string[];
  readonly targetFiles: readonly string[];
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
  readonly changeSet: CheckRunContext["changeSet"];
};

type PairingSourcesReader = (
  root: string,
  files: readonly string[],
) => Promise<Record<string, string>>;

/** Reads only sources needed to relocate an observation, including renames. */
export async function pairingSources(
  input: PairingSourcesInput,
  read: PairingSourcesReader = readSources,
) {
  if (
    input.baselineObservations.length === 0 ||
    input.targetObservations.length === 0
  )
    return { baseline: {}, target: {} };
  const renames = renamedPaths(input.changeSet.files);
  const baselineFiles = new Set(input.baselineFiles);
  const targetFiles = new Set(input.targetFiles);
  const targetLocations = new Set(
    input.targetObservations.map(({ location }) => location?.file),
  );
  const baselineNeeded = new Set<string>();
  const targetNeeded = new Set<string>();
  for (const { location } of input.baselineObservations) {
    if (location === undefined) continue;
    const file = location.file;
    const target = renames.get(file) ?? file;
    if (
      !baselineFiles.has(file) ||
      !targetFiles.has(target) ||
      !targetLocations.has(target)
    )
      continue;
    baselineNeeded.add(file);
    targetNeeded.add(target);
  }
  const [baseline, target] = await joinSnapshotReaders([
    read(input.baselineDir, [...baselineNeeded].sort()),
    read(input.targetDir, [...targetNeeded].sort()),
  ]);
  return { baseline: baseline!, target: target! };
}

function declaresEslintConfig(manifest: Record<string, unknown>): boolean {
  return Object.hasOwn(manifest, "eslintConfig");
}

async function hasConfiguration(
  root: string,
  project: string,
): Promise<boolean> {
  let directory = resolve(root, project);
  for (;;) {
    const present = await joinSnapshotReaders(
      ESLINT_CONFIG_FILE_NAMES.map((name) =>
        access(join(directory, name)).then(
          () => true,
          () => false,
        ),
      ),
    );
    if (present.includes(true)) return true;
    const manifest = await readBoundedJsonObject(
      join(directory, "package.json"),
    ).catch(() => undefined);
    if (manifest !== undefined && declaresEslintConfig(manifest)) return true;
    const parent = dirname(directory);
    if (!isContainedPath(root, parent)) return false;
    directory = parent;
  }
}

type InspectionSide = "baseline" | "target";

function workspaceFor(
  inspection: CheckRunContext["targetInspection"],
  projectRoot: string,
) {
  return inspection.workspaces.find((w) => w.relativeRoot === projectRoot);
}

function lintableFiles(
  context: CheckRunContext,
  side: InspectionSide,
  narrow: boolean,
): string[] {
  const selected = narrow
    ? selectedChangedPaths(context, "lint", side)
    : undefined;
  const inspection =
    side === "baseline" ? context.baselineInspection : context.targetInspection;
  return (
    workspaceFor(inspection, context.target.relativeRoot)?.sourceFiles.filter(
      (file) =>
        LINTABLE_SOURCE.test(file) &&
        (selected === undefined || selected.has(file)) &&
        context.policyForFile("lint", file, side).severity !== "off",
    ) ?? []
  );
}

async function loadBaselineConfig(context: CheckRunContext) {
  const relativeConfig = normalizeRepositoryRelativePath(
    relative(
      resolve(context.repositoryRoot),
      resolve(
        context.config.configPath ??
          join(context.repositoryRoot, CONFIG_FILENAME),
      ),
    ),
  );
  const baselineConfigPath = join(
    context.snapshots.baselineDir,
    relativeConfig,
  );
  return access(baselineConfigPath).then(
    () => loadConfig(context.snapshots.baselineDir, baselineConfigPath),
    () => resolveConfig(undefined),
  );
}

/** Whether the baseline also selected project ESLint and had configuration. */
async function baselineUsesProjectEslint(
  context: CheckRunContext,
  baselineConfig: Awaited<ReturnType<typeof loadBaselineConfig>>,
): Promise<boolean> {
  const baselineWorkspace = workspaceFor(
    context.baselineInspection,
    context.target.relativeRoot,
  );
  if (baselineWorkspace === undefined) return false;
  const previousPolicy = resolveWorkspaceLintPolicy(
    baselineConfig,
    baselineWorkspace,
  );
  return (
    previousPolicy.engine === "project" &&
    previousPolicy.severity !== "off" &&
    (await hasConfiguration(
      context.snapshots.baselineDir,
      context.target.relativeRoot,
    ))
  );
}

function observationsOf(
  result: ProjectEslintResult | undefined,
  full: boolean,
): Observation[] {
  return (
    result?.diagnostics.map((diagnostic) =>
      convertProjectEslintDiagnostic(diagnostic, full),
    ) ?? []
  );
}

function projectEslintAnalysis(
  context: CheckRunContext,
  target: ProjectEslintResult,
  compared: boolean,
  full: boolean,
): EslintAnalysis {
  const excludedFiles =
    workspaceFor(
      context.targetInspection,
      context.target.relativeRoot,
    )?.sourceFiles.filter(
      (file) =>
        LINTABLE_SOURCE.test(file) &&
        context.policyForFile("lint", file, "target").severity === "off",
    ).length ?? 0;
  return {
    version: SUPPORTED_PROJECT_ESLINT_VERSION,
    excludedFiles,
    checkedFiles: target.checkedFiles.length,
    ignoredFiles: target.ignoredFiles.length,
    baseline: compared ? "compared" : "new-coverage",
    messages: target.messages,
    ...(context.config.reporting.projectEslintMessages === "full" && !full
      ? { messageNotice: "permission-required" as const }
      : {}),
  };
}

export async function collectProjectEslint(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  try {
    const checkoutRoot = await realpath(context.repositoryRoot);
    const projectRoot = context.target.relativeRoot;
    const permit = await requireProjectEslintTrust(checkoutRoot, projectRoot);
    const full =
      context.config.reporting.projectEslintMessages === "full" &&
      projectEslintSourceMessagesAllowed(permit);
    const narrow = await projectLintScopeIsNarrow(context);
    const before = lintableFiles(context, "baseline", narrow),
      after = lintableFiles(context, "target", narrow);
    // Both sides use the target's installation, so inspect it once.
    const input = {
      checkoutRoot,
      projectRoot,
      signal: context.signal,
      permit,
      messages: full ? ("full" as const) : ("redacted" as const),
      allowSourceMessages: full,
      installationSnapshotRoot: context.snapshots.targetDir,
      resolveInstallation: createProjectEslintInstallationResolver(
        checkoutRoot,
        context.snapshots.targetDir,
      ),
    };
    const target = await runProjectEslint({
      ...input,
      snapshotRoot: context.snapshots.targetDir,
      files: after,
    });
    const baselineConfig = await loadBaselineConfig(context);
    const baseline =
      (await baselineUsesProjectEslint(context, baselineConfig)) &&
      before.length > 0
        ? await runProjectEslint({
            ...input,
            snapshotRoot: context.snapshots.baselineDir,
            files: before,
          })
        : undefined;
    const baselineObservations = observationsOf(baseline, full);
    const baselineFiles = [...before];
    const checkedFiles =
      context.baseComparison && narrow
        ? [...target.checkedFiles, ...(baseline?.checkedFiles ?? [])]
        : undefined;
    const targetFiles = new Set(after);
    const oldPaths = new Set(
      [...context.changeSet.files.values()].flatMap((file) =>
        file.status === "renamed" &&
        file.previousPath !== undefined &&
        targetFiles.has(file.path)
          ? [file.previousPath]
          : [],
      ),
    );
    let compared = baseline !== undefined;
    for (const oldWorkspace of context.baselineInspection.workspaces) {
      if (oldWorkspace.relativeRoot === projectRoot) continue;
      const files = oldWorkspace.sourceFiles.filter(
        (file) =>
          oldPaths.has(file) &&
          context.policyForFile("lint", file, "baseline").severity !== "off",
      );
      if (files.length === 0) continue;
      const policy = resolveWorkspaceLintPolicy(baselineConfig, oldWorkspace);
      if (
        policy.engine !== "project" ||
        policy.severity === "off" ||
        !(await hasConfiguration(
          context.snapshots.baselineDir,
          oldWorkspace.relativeRoot,
        ))
      )
        continue;
      const oldPermit = await requireProjectEslintTrust(
        checkoutRoot,
        oldWorkspace.relativeRoot,
      );
      const oldFull = full && projectEslintSourceMessagesAllowed(oldPermit);
      const old = await runProjectEslint({
        ...input,
        messages: oldFull ? "full" : "redacted",
        allowSourceMessages: oldFull,
        projectRoot: oldWorkspace.relativeRoot,
        permit: oldPermit,
        snapshotRoot: context.snapshots.baselineDir,
        files,
      });
      baselineFiles.push(...files);
      if (checkedFiles !== undefined)
        for (const file of old.checkedFiles) checkedFiles.push(file);
      baselineObservations.push(
        ...old.diagnostics.map((diagnostic) =>
          convertProjectEslintDiagnostic(diagnostic, oldFull),
        ),
      );
      compared = true;
    }
    const targetObservations = observationsOf(target, full);
    const sources = await pairingSources({
      baselineDir: context.snapshots.baselineDir,
      targetDir: context.snapshots.targetDir,
      baselineFiles,
      targetFiles: after,
      baselineObservations,
      targetObservations,
      changeSet: context.changeSet,
    });
    const paired = pairLocationObservations(
      {
        observations: baselineObservations,
        files: sources.baseline,
      },
      {
        observations: targetObservations,
        files: sources.target,
      },
      context.changeSet,
    );
    return {
      checkId: "lint",
      ...(context.baseComparison && narrow
        ? {
            coverageEvidence: coverageEvidence("selected", checkedFiles ?? []),
          }
        : {}),
      ...(!narrow && !context.changeSet.isEmpty
        ? {
            scopeReason:
              context.policy.when === "always"
                ? ("policy" as const)
                : context.mergeComparison
                  ? ("merge" as const)
                  : ("projectConfig" as const),
          }
        : {}),
      target: context.target,
      ...paired,
      projectDelta: true,
      eslintAnalysis: projectEslintAnalysis(context, target, compared, full),
    };
  } catch (error) {
    context.signal.throwIfAborted();
    throw projectEslintIncomplete(error);
  }
}
