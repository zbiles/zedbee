import { needsOldSide } from "../../../../core/checks/results/needs-old-side.js";
import {
  baselineUsesProjectEslint,
  loadBaselineConfig,
} from "../../data/project/baseline-selection.js";
import {
  type ProjectEslintInput,
  ProjectEslintFailureError,
  type ProjectEslintResult,
} from "../../contract/project/types.js";
import { findWorkspace } from "../../../../core/project/workspace-owner.js";
import type { ResolvedConfig } from "../../../../core/configuration/resolved-config.js";
import type { SnapshotSide } from "../../../../core/configuration/file-policy.js";
import { contextSnapshot } from "../../../../core/checks/project/snapshot-side.js";
import { SUPPORTED_PROJECT_ESLINT_VERSION } from "../../../../core/catalog/supported-eslint-version.js";
import { canonicalPath } from "../../../../core/platform/canonical-path.js";
import type {
  CheckObservationSet,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import { CheckIncompleteError } from "../../../../core/checks/failures/incomplete-error.js";
import { pairLocationObservations } from "../../../../core/findings/attribution/pair-locations.js";
import { convertProjectEslintDiagnostic } from "./diagnostics.js";
import { runProjectEslint } from "../../data/project/engine.js";
import {
  requireProjectEslintTrust,
  projectEslintSourceMessagesAllowed,
} from "../../data/project/trust.js";
import { createProjectEslintInstallationResolver } from "../../data/project/installation.js";
import type {
  EslintAnalysis,
  Observation,
} from "../../../../core/findings/types.js";
import { MANAGED_SOURCE_PATH } from "../../../../core/project/source-paths.js";
import { coverageEvidence } from "../../../../core/findings/coverage-evidence.js";
import { selectedChangedPaths } from "../../../../core/checks/project/changed-file-paths.js";
import { projectLintScopeIsNarrow } from "../../../../core/checks/applicability/project-eslint-scope.js";
import { pairingSources } from "./pairing-sources.js";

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
  /** Without this, the old files are found but not linted. */
  readonly needed: boolean;
  readonly files: string[];
  readonly checkedFiles: string[];
  readonly observations: Observation[];
  /** False when no baseline workspace used the project's ESLint. */
  compared: boolean;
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
    if (!baseline.needed) continue;
    const permit = await requireProjectEslintTrust(
      input.checkoutRoot,
      workspace.relativeRoot,
    );
    const oldFull = full && projectEslintSourceMessagesAllowed(permit);
    const result = await runProjectEslint({
      ...input,
      messages: oldFull ? "full" : "redacted",
      allowSourceMessages: oldFull,
      projectRoot: workspace.relativeRoot,
      permit,
      snapshotRoot: context.snapshots.baselineDir,
      files,
    });
    baseline.files.push(...files);
    recordBaseline(baseline, result, oldFull);
  }
}

/** Finds out whether the last commit used the project's ESLint, and runs it
 * there when its problems are needed. */
async function collectBaseline(
  session: ProjectLintSession,
  files: readonly string[],
  targetFiles: readonly string[],
  needed: boolean,
): Promise<BaselineLint> {
  const { context, input, full } = session;
  const baseline: BaselineLint = {
    needed,
    files: [...files],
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
    if (baseline.needed)
      recordBaseline(
        baseline,
        await runProjectEslint({
          ...input,
          snapshotRoot: context.snapshots.baselineDir,
          files,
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
    needsOldSide(context, targetObservations),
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
