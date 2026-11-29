import { SUPPORTED_PROJECT_ESLINT_VERSION } from "./supported-version.js";
import { loadConfig } from "../../../config/load-config.js";
import { CONFIG_FILENAME } from "../../../config/selection-path.js";
import { resolveConfig } from "../../../config/profiles.js";
import { resolveWorkspaceLintPolicy } from "../../../config/target-policy.js";
import { normalizeRepositoryRelativePath } from "../../../attribution/fingerprint.js";
import { relative } from "node:path";
import { access } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import type { CheckObservationSet, CheckRunContext } from "../../adapter.js";
import { CheckIncompleteError } from "../../incomplete-error.js";
import { pairLocationObservations } from "../../../attribution/pair-locations.js";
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
import type { EslintAnalysis, Observation } from "../../../core/types.js";
import { renamedPaths } from "../../../attribution/source-moves.js";
import { MANAGED_SOURCE_PATH } from "../../../inspection/source-paths.js";
import {
  canonicalizeSnapshotRoot,
  isContainedPath,
  readContainedFile,
} from "../../../inspection/read-json.js";
import { captureSnapshotRegistry } from "../../../inspection/snapshot-registry.js";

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
  const reads = await Promise.all(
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
  const [baseline, target] = await Promise.all([
    read(input.baselineDir, [...baselineNeeded].sort()),
    read(input.targetDir, [...targetNeeded].sort()),
  ]);
  return { baseline, target };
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
    const present = await Promise.all(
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
): string[] {
  const inspection =
    side === "baseline" ? context.baselineInspection : context.targetInspection;
  return (
    workspaceFor(inspection, context.target.relativeRoot)?.sourceFiles.filter(
      (file) =>
        LINTABLE_SOURCE.test(file) &&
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
): Promise<boolean> {
  const baselineConfig = await loadBaselineConfig(context);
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
  after: readonly string[],
  compared: boolean,
  full: boolean,
): EslintAnalysis {
  const lintable =
    workspaceFor(
      context.targetInspection,
      context.target.relativeRoot,
    )?.sourceFiles.filter((file) => LINTABLE_SOURCE.test(file)).length ?? 0;
  return {
    version: SUPPORTED_PROJECT_ESLINT_VERSION,
    excludedFiles: lintable - after.length,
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
    const before = lintableFiles(context, "baseline"),
      after = lintableFiles(context, "target");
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
    const baseline =
      (await baselineUsesProjectEslint(context)) && before.length > 0
        ? await runProjectEslint({
            ...input,
            snapshotRoot: context.snapshots.baselineDir,
            files: before,
          })
        : undefined;
    const baselineObservations = observationsOf(baseline, full);
    const targetObservations = observationsOf(target, full);
    const sources = await pairingSources({
      baselineDir: context.snapshots.baselineDir,
      targetDir: context.snapshots.targetDir,
      baselineFiles: before,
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
      target: context.target,
      ...paired,
      projectDelta: true,
      eslintAnalysis: projectEslintAnalysis(
        context,
        target,
        after,
        baseline !== undefined,
        full,
      ),
    };
  } catch (error) {
    context.signal.throwIfAborted();
    throw projectEslintIncomplete(error);
  }
}
