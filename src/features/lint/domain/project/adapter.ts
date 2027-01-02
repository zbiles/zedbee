import {
  baselineUsesProjectEslint,
  loadBaselineConfig,
} from "#src/features/lint/data/project/baseline-selection.js";
import {
  type ProjectEslintInput,
  ProjectEslintFailureError,
  type ProjectEslintResult,
} from "#src/features/lint/contract/project/types.js";
import { findWorkspace } from "#src/core/project/workspace-owner.js";
import type { ResolvedConfig } from "#src/core/configuration/resolved-config.js";
import type { SnapshotSide } from "#src/core/configuration/file-policy.js";
import { contextSnapshot } from "#src/core/checks/project/snapshot-side.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "#src/core/catalog/supported-eslint-version.js";
import { canonicalPath } from "#src/core/platform/canonical-path.js";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "#src/core/checks/contract/adapter.js";
import { renamedPaths } from "#src/core/findings/attribution/renamed-paths.js";
import { pairLocationObservations } from "#src/core/findings/attribution/pair-locations.js";
import { convertProjectEslintDiagnostic } from "./diagnostics.js";
import { runProjectEslint } from "#src/features/lint/data/project/engine.js";
import {
  requireProjectEslintTrust,
  projectEslintSourceMessagesAllowed,
} from "#src/features/lint/data/project/trust.js";
import { createProjectEslintInstallationResolver } from "#src/features/lint/data/project/installation.js";
import type { EslintAnalysis, Observation } from "#src/core/findings/types.js";
import { MANAGED_SOURCE_PATH } from "#src/core/project/source-paths.js";
import { coverageEvidence } from "#src/core/findings/coverage-evidence.js";
import { selectedChangedPaths } from "#src/core/checks/project/changed-file-paths.js";
import { projectLintScopeIsNarrow } from "#src/core/checks/applicability/project-eslint-scope.js";
import {
  EarlierConfigurationError,
  projectEslintIncomplete,
} from "./incomplete.js";
import { pairingSources } from "./pairing-sources.js";

function targetWorkspace(context: CheckRunContext, side: SnapshotSide) {
  return findWorkspace(
    contextSnapshot(context, side).inspection,
    context.target.relativeRoot,
  );
}

function lintableFiles(
  context: CheckRunContext,
  side: SnapshotSide,
  narrow: boolean,
): string[] {
  const selected = narrow
    ? selectedChangedPaths(context, "lint", side)
    : undefined;
  return (
    targetWorkspace(context, side)?.sourceFiles.filter(
      (file) =>
        MANAGED_SOURCE_PATH.test(file) &&
        (selected === undefined || selected.has(file)) &&
        context.policyForFile("lint", file, side).severity !== "off",
    ) ?? []
  );
}

function observationsOf(
  result: ProjectEslintResult,
  full: boolean,
): Observation[] {
  return result.diagnostics.map((diagnostic) =>
    convertProjectEslintDiagnostic(diagnostic, full),
  );
}

function projectEslintAnalysis(
  context: CheckRunContext,
  target: ProjectEslintResult,
  compared: boolean,
  full: boolean,
): EslintAnalysis {
  const excludedFiles =
    targetWorkspace(context, "target")?.sourceFiles.filter(
      (file) =>
        MANAGED_SOURCE_PATH.test(file) &&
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

type SharedRunInput = Omit<ProjectEslintInput, "files" | "snapshotRoot">;

/** Everything the runs of one check share: consent, scope and installation. */
interface ProjectLintSession {
  readonly context: CheckRunContext;
  readonly input: SharedRunInput;
  readonly narrow: boolean;
  /** Whether consent and configuration allow source-bearing messages. */
  readonly full: boolean;
}

async function openSession(
  context: CheckRunContext,
): Promise<ProjectLintSession> {
  const checkoutRoot = await canonicalPath(context.repositoryRoot);
  const projectRoot = context.target.relativeRoot;
  const permit = await requireProjectEslintTrust(checkoutRoot, projectRoot);
  const full =
    context.config.reporting.projectEslintMessages === "full" &&
    projectEslintSourceMessagesAllowed(permit);
  return {
    context,
    narrow: await projectLintScopeIsNarrow(context),
    full,
    // Both sides use the target's installation, so inspect it once.
    input: {
      checkoutRoot,
      projectRoot,
      signal: context.signal,
      permit,
      messages: full ? "full" : "redacted",
      allowSourceMessages: full,
      installationSnapshotRoot: context.snapshots.targetDir,
      resolveInstallation: createProjectEslintInstallationResolver(
        checkoutRoot,
        context.snapshots.targetDir,
      ),
    },
  };
}

/** Baseline coverage gathered across every workspace that supplied it. */
interface BaselineLint {
  /** Whether problems in this old file could match one in the new version. */
  readonly needs: (file: string) => boolean;
  readonly files: string[];
  readonly checkedFiles: string[];
  readonly observations: Observation[];
  /** False when no baseline workspace used the project's ESLint. */
  compared: boolean;
}

/**
 * An old problem only matches one in the same file, or in code that the change
 * moved, so the other old files are not worth linting. A base comparison also
 * reports the old files it covered, so it lints them all.
 */
function oldFilesToLint(
  { baseComparison, changeSet }: CheckRunContext,
  targetObservations: readonly Observation[],
): (file: string) => boolean {
  if (baseComparison) return () => true;
  if (targetObservations.length === 0) return () => false;
  const renames = renamedPaths(changeSet.files);
  const withProblems = new Set(
    targetObservations.map(({ location }) => location?.file),
  );
  return (file) =>
    renames.has(file) || changeSet.files.has(file) || withProblems.has(file);
}

function recordBaseline(
  baseline: BaselineLint,
  result: ProjectEslintResult,
  full: boolean,
): void {
  for (const file of result.checkedFiles) baseline.checkedFiles.push(file);
  for (const observation of observationsOf(result, full))
    baseline.observations.push(observation);
}

/** Lints files of the earlier version, with its own configuration. */
async function lintEarlierVersion(
  input: ProjectEslintInput,
): Promise<ProjectEslintResult> {
  try {
    return await runProjectEslint(input);
  } catch (error) {
    if (
      error instanceof ProjectEslintFailureError &&
      error.code === "PROJECT_ESLINT_CONFIG_INVALID"
    )
      throw new EarlierConfigurationError();
    throw error;
  }
}

/** Lints files renamed into this project where their old workspace had them. */
async function collectRenamedFiles(
  { context, input, full }: ProjectLintSession,
  baselineConfig: ResolvedConfig,
  targetFiles: ReadonlySet<string>,
  baseline: BaselineLint,
): Promise<void> {
  const oldPaths = new Set(
    [...context.changeSet.files.values()].flatMap((file) =>
      file.status === "renamed" &&
      file.previousPath !== undefined &&
      targetFiles.has(file.path)
        ? [file.previousPath]
        : [],
    ),
  );
  for (const workspace of context.baselineInspection.workspaces) {
    if (workspace.relativeRoot === input.projectRoot) continue;
    const files = workspace.sourceFiles.filter(
      (file) =>
        oldPaths.has(file) &&
        context.policyForFile("lint", file, "baseline").severity !== "off",
    );
    if (
      files.length === 0 ||
      !(await baselineUsesProjectEslint(context, baselineConfig, workspace))
    )
      continue;
    baseline.compared = true;
    const needed = files.filter(baseline.needs);
    if (needed.length === 0) continue;
    const permit = await requireProjectEslintTrust(
      input.checkoutRoot,
      workspace.relativeRoot,
    );
    const oldFull = full && projectEslintSourceMessagesAllowed(permit);
    const result = await lintEarlierVersion({
      ...input,
      messages: oldFull ? "full" : "redacted",
      allowSourceMessages: oldFull,
      projectRoot: workspace.relativeRoot,
      permit,
      snapshotRoot: context.snapshots.baselineDir,
      files: needed,
    });
    baseline.files.push(...needed);
    recordBaseline(baseline, result, oldFull);
  }
}

/** Finds out whether the last commit used the project's ESLint, and runs it
 * there when its problems are needed. */
async function collectBaseline(
  session: ProjectLintSession,
  files: readonly string[],
  targetFiles: readonly string[],
  needs: BaselineLint["needs"],
): Promise<BaselineLint> {
  const { context, input, full } = session;
  const baseline: BaselineLint = {
    needs,
    files: files.filter(needs),
    checkedFiles: [],
    observations: [],
    compared: false,
  };
  const baselineConfig = await loadBaselineConfig(context);
  const workspace = targetWorkspace(context, "baseline");
  if (
    workspace !== undefined &&
    (await baselineUsesProjectEslint(context, baselineConfig, workspace)) &&
    files.length > 0
  ) {
    baseline.compared = true;
    if (baseline.files.length > 0)
      recordBaseline(
        baseline,
        await lintEarlierVersion({
          ...input,
          snapshotRoot: context.snapshots.baselineDir,
          files: [...baseline.files],
        }),
        full,
      );
  }
  await collectRenamedFiles(
    session,
    baselineConfig,
    new Set(targetFiles),
    baseline,
  );
  return baseline;
}

function scopeReason(
  context: CheckRunContext,
): NonNullable<CheckObservationSet["scopeReason"]> {
  if (context.policy.when === "always") return "policy";
  return context.mergeComparison ? "merge" : "projectConfig";
}

async function collectWithProjectEslint(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const session = await openSession(context);
  const { input, narrow, full } = session;
  const baselineFiles = lintableFiles(context, "baseline", narrow);
  const targetFiles = lintableFiles(context, "target", narrow);
  const target = await runProjectEslint({
    ...input,
    snapshotRoot: context.snapshots.targetDir,
    files: targetFiles,
  });
  const targetObservations = observationsOf(target, full);
  const baseline = await collectBaseline(
    session,
    baselineFiles,
    targetFiles,
    oldFilesToLint(context, targetObservations),
  );
  const sources = await pairingSources({
    baselineDir: context.snapshots.baselineDir,
    targetDir: context.snapshots.targetDir,
    baselineFiles: baseline.files,
    targetFiles,
    baselineObservations: baseline.observations,
    targetObservations,
    changeSet: context.changeSet,
  });
  return {
    checkId: "lint",
    ...(context.baseComparison && narrow
      ? {
          coverageEvidence: coverageEvidence("selected", [
            ...target.checkedFiles,
            ...baseline.checkedFiles,
          ]),
        }
      : {}),
    ...(!narrow && !context.changeSet.isEmpty
      ? { scopeReason: scopeReason(context) }
      : {}),
    target: context.target,
    ...pairLocationObservations(
      { observations: baseline.observations, files: sources.baseline },
      { observations: targetObservations, files: sources.target },
      context.changeSet,
    ),
    projectDelta: true,
    eslintAnalysis: projectEslintAnalysis(
      context,
      target,
      baseline.compared,
      full,
    ),
  };
}

export async function collectProjectEslint(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  try {
    return await collectWithProjectEslint(context);
  } catch (error) {
    context.signal.throwIfAborted();
    throw projectEslintIncomplete(error);
  }
}
