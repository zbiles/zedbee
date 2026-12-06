import { SUPPORTED_PROJECT_ESLINT_VERSION } from "./supported-version.js";
import { loadConfig } from "../../../config/load-config.js";
import { resolveConfig } from "../../../config/profiles.js";
import { resolveWorkspaceLintPolicy } from "../../../config/target-policy.js";
import { normalizeRepositoryRelativePath } from "../../../attribution/fingerprint.js";
import { relative } from "node:path";
import { access, readFile } from "node:fs/promises";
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
import { ProjectEslintFailureError } from "./types.js";
import { ESLINT_CONFIG_FILE_NAMES } from "./config-files.js";
import type { Observation } from "../../../core/types.js";
import { renamedPaths } from "../../../attribution/source-moves.js";
import { MANAGED_SOURCE_PATH } from "../../../inspection/source-paths.js";
import { selectedChangedPaths } from "../../changed-file-paths.js";
import { projectLintScopeIsNarrow } from "./scope.js";

const LINTABLE_SOURCE = MANAGED_SOURCE_PATH;

const readSources = async (root: string, files: readonly string[]) =>
  Object.fromEntries(
    await Promise.all(
      files.map(async (file) => [
        file,
        await readFile(join(root, file), "utf8"),
      ]),
    ),
  );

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
    const manifest = await readFile(
      join(directory, "package.json"),
      "utf8",
    ).catch(() => "");
    try {
      if (Object.hasOwn(JSON.parse(manifest), "eslintConfig")) return true;
    } catch {
      /* Not configuration presence. */
    }
    if (directory === root || dirname(directory) === directory) return false;
    directory = dirname(directory);
  }
}
export async function collectProjectEslint(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  try {
    const checkoutRoot = await realpath(context.repositoryRoot);
    const projectRoot = context.target.relativeRoot;
    const workspaceIn = (inspection: CheckRunContext["targetInspection"]) =>
      inspection.workspaces.find((w) => w.relativeRoot === projectRoot);
    const permit = await requireProjectEslintTrust(checkoutRoot, projectRoot);
    const full =
      context.config.reporting.projectEslintMessages === "full" &&
      projectEslintSourceMessagesAllowed(permit);
    const narrow = await projectLintScopeIsNarrow(context);
    const filesFor = (side: "baseline" | "target") => {
      const selected = narrow
        ? selectedChangedPaths(context, "lint", side)
        : undefined;
      const inspection =
        side === "baseline"
          ? context.baselineInspection
          : context.targetInspection;
      return (
        workspaceIn(inspection)?.sourceFiles.filter(
          (file) =>
            LINTABLE_SOURCE.test(file) &&
            (selected === undefined || selected.has(file)) &&
            context.policyForFile("lint", file, side).severity !== "off",
        ) ?? []
      );
    };
    const before = filesFor("baseline"),
      after = filesFor("target");
    const input = {
      checkoutRoot,
      projectRoot,
      signal: context.signal,
      permit,
      messages: full ? ("full" as const) : ("redacted" as const),
      allowSourceMessages: full,
      installationSnapshotRoot: context.snapshots.targetDir,
    };
    const target = await runProjectEslint({
      ...input,
      snapshotRoot: context.snapshots.targetDir,
      files: after,
    });
    const relativeConfig = normalizeRepositoryRelativePath(
      relative(
        resolve(context.repositoryRoot),
        resolve(
          context.config.configPath ??
            join(context.repositoryRoot, ".zedbeerc.jsonc"),
        ),
      ),
    );
    const baselineConfigPath = join(
      context.snapshots.baselineDir,
      relativeConfig,
    );
    const baselineConfig = await access(baselineConfigPath).then(
      () => loadConfig(context.snapshots.baselineDir, baselineConfigPath),
      () => resolveConfig(undefined),
    );
    const baselineWorkspace = workspaceIn(context.baselineInspection);
    const previousPolicy =
      baselineWorkspace === undefined
        ? undefined
        : resolveWorkspaceLintPolicy(baselineConfig, baselineWorkspace);
    const baselinePresent =
      previousPolicy?.engine === "project" &&
      previousPolicy.severity !== "off" &&
      (await hasConfiguration(context.snapshots.baselineDir, projectRoot));
    const baseline =
      baselinePresent && before.length > 0
        ? await runProjectEslint({
            ...input,
            snapshotRoot: context.snapshots.baselineDir,
            files: before,
          })
        : undefined;
    const baselineObservations =
      baseline?.diagnostics.map((diagnostic) =>
        convertProjectEslintDiagnostic(diagnostic, full),
      ) ?? [];
    const baselineFiles = [...before];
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
      baselineObservations.push(
        ...old.diagnostics.map((diagnostic) =>
          convertProjectEslintDiagnostic(diagnostic, oldFull),
        ),
      );
      compared = true;
    }
    const targetObservations = target.diagnostics.map((diagnostic) =>
      convertProjectEslintDiagnostic(diagnostic, full),
    );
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
      eslintAnalysis: {
        version: SUPPORTED_PROJECT_ESLINT_VERSION,
        excludedFiles:
          workspaceIn(context.targetInspection)
            ?.sourceFiles.filter((file) => LINTABLE_SOURCE.test(file))
            .filter(
              (file) =>
                context.policyForFile("lint", file, "target").severity ===
                "off",
            ).length ?? 0,
        checkedFiles: target.checkedFiles.length,
        ignoredFiles: target.ignoredFiles.length,
        baseline: compared ? "compared" : "new-coverage",
        messages: target.messages,
        ...(context.config.reporting.projectEslintMessages === "full" && !full
          ? { messageNotice: "permission-required" as const }
          : {}),
      },
    };
  } catch (error) {
    context.signal.throwIfAborted();
    throw projectEslintIncomplete(error);
  }
}
