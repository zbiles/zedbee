import { LIMITS } from "../../settings/limits.js";
import {
  MANAGED_SOURCE_PATH,
  MANAGED_TYPESCRIPT_PATH,
} from "../../project/source-paths.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { verifyComparisonInputs } from "../project/comparison-context.js";
import { collectProjectEslint } from "./project/adapter.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import { collectRenamedBaselines } from "../results/renamed-baselines.js";
import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { selectedChangedPaths } from "../project/changed-file-paths.js";
import { isChangedSourceLintScope } from "./scope.js";
import { classifyCompilerChanges } from "../compiler/change-inputs.js";
import { compilerInputRelevance } from "../compiler/inputs.js";
import { InvalidEslintBatch, validatedBatchResults } from "./batch-results.js";
import type * as ts from "typescript";
import type { ESLint, Linter } from "eslint";
import type {
  CheckObservationSet,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import type { Observation } from "../../findings/types.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { RepositoryInspection } from "../../project/types.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import {
  pairLocationObservations,
  type SnapshotLocationObservations,
} from "../../findings/attribution/pair-locations.js";
import { convertEslintMessage } from "./convert-message.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { analyzerDiagnostic } from "../results/diagnostics.js";
import {
  type AnalyzerOperation,
  type EslintFailureDetails,
} from "../../findings/analyzer-diagnostic.js";
import {
  createManagedEslint,
  type ManagedEslintOptions,
} from "./load-engine.js";
import { eslintFailureDetails, ManagedEslintFailure } from "./failure.js";
import { planManagedEslintFixes } from "./fix-provider.js";
import { captureAnalysisDependencies } from "../typescript/reuse-inputs.js";
import {
  createSnapshotProjectCoverage,
  type SnapshotProjectCoverage,
} from "../typescript/project-coverage.js";
import { settleSnapshotSides } from "../dispatch/settle-snapshot-sides.js";
import { isAnalyzerWorker } from "../runner/context.js";
import type {
  FilePolicyResolver,
  SnapshotSide,
} from "../../configuration/file-policy.js";
import { groupFilesByRules } from "./managed-config.js";

type LintEslintEngineFactory = (
  options: ManagedEslintOptions,
) => Pick<ESLint, "lintFiles">;

interface PreparedLintSide {
  readonly canonicalRoot: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly groups: ReturnType<typeof groupFilesByRules>;
  readonly typedProject?: { readonly programs: readonly ts.Program[] };
  readonly coveredTypeScript?: ReadonlySet<string>;
  readonly projectPaths?: readonly string[];
}

type LintBatch = Readonly<{ files: readonly string[]; basic: boolean }>;

/** Where a lint batch failure is reported; shared by collect and planFixes. */
interface LintBatchScope {
  readonly side: SnapshotSide;
  readonly ref: string | null | undefined;
  readonly projectPaths: readonly string[] | undefined;
  readonly operation: AnalyzerOperation;
}

function lintBatches(
  prepared: PreparedLintSide,
  files: readonly string[],
): readonly LintBatch[] {
  const covered = prepared.coveredTypeScript ?? new Set<string>();
  const typedFiles = files.filter(
    (path) => !MANAGED_TYPESCRIPT_PATH.test(path) || covered.has(path),
  );
  const basicFiles = files.filter(
    (path) => MANAGED_TYPESCRIPT_PATH.test(path) && !covered.has(path),
  );
  return Object.freeze([
    ...(typedFiles.length === 0
      ? []
      : [{ files: Object.freeze(typedFiles), basic: false }]),
    ...(basicFiles.length === 0
      ? []
      : [{ files: Object.freeze(basicFiles), basic: true }]),
  ]);
}

function snapshotLabel(side: SnapshotSide, ref?: string | null): string {
  const label = side === "baseline" ? "baseline snapshot" : "target snapshot";
  // Only trusted, resolved Git identities are useful here. Never echo arbitrary
  // CLI references or exception prose into a diagnostic.
  return typeof ref === "string" && /^(?:HEAD|[a-f0-9]{40,64})$/iu.test(ref)
    ? `${label} (${ref})`
    : label;
}

function lintEngineOptions(
  prepared: PreparedLintSide,
  group: PreparedLintSide["groups"][number],
  batch: LintBatch,
): ManagedEslintOptions {
  return {
    cwd: prepared.canonicalRoot,
    mode: "lint",
    managedIgnores: [],
    ruleOverrides: group.rules,
    ...(batch.basic
      ? { typeInformation: "basic" as const }
      : prepared.typedProject === undefined
        ? {}
        : { typedProject: prepared.typedProject }),
  };
}

function typedFailureExplanation(
  reason: "parser" | "execution" | "invalid-response",
  failedPath: string | undefined,
): string {
  if (reason === "parser")
    return "The TypeScript parser rejected a requested file without a source location.";
  if (reason === "invalid-response")
    return "ESLint returned incomplete or unexpected file coverage for the requested batch.";
  return failedPath === undefined
    ? "ESLint failed while analyzing the requested batch; the failing file is unknown."
    : "ESLint failed while analyzing the identified file; the remaining batch was not completed.";
}

function typedFailureDetails(
  failure: EslintFailureDetails | undefined,
): string {
  if (failure === undefined) return "";
  return [
    failure.type === undefined ? "" : ` Error type: ${failure.type}.`,
    failure.ruleId === undefined ? "" : ` Managed rule: ${failure.ruleId}.`,
    failure.reason === undefined
      ? ""
      : " Known engine error: Cannot read properties of undefined (reading 'some'). The promise rule received an unexpected TypeScript type shape.",
  ].join("");
}

function typedFailure(options: {
  readonly side: SnapshotSide;
  readonly ref: string | null | undefined;
  readonly files: readonly string[];
  readonly projectPaths: readonly string[] | undefined;
  readonly reason: "parser" | "execution" | "invalid-response";
  readonly operation?: AnalyzerOperation;
  readonly error?: unknown;
}): CheckIncompleteError {
  const failure =
    options.reason !== "execution"
      ? undefined
      : options.error instanceof ManagedEslintFailure
        ? options.error.details
        : eslintFailureDetails(options.error);
  const failedPath =
    options.error instanceof ManagedEslintFailure &&
    options.files.includes(options.error.path)
      ? options.error.path
      : undefined;
  const files = failedPath === undefined ? options.files : [failedPath];
  const explanation = typedFailureExplanation(options.reason, failedPath);
  const details = typedFailureDetails(failure);
  return new CheckIncompleteError({
    code: "TYPED_LINT_ANALYSIS_FAILED",
    message: `Typed lint could not complete for the ${snapshotLabel(options.side, options.ref)}. ${explanation}${details}`,
    remediation: `${failure?.reason === undefined ? "" : "Reinstall an updated Zedbee package so its TypeScript analyzer dependencies are installed together, then retry. "}Project coverage was prepared before this failure. Use the requested paths, loaded projects, snapshot identity, and analyzer diagnostic to report a Zedbee typed-lint compatibility issue. For a commit comparison, inspect the configurations tracked in the baseline and target commits.`,
    paths: files,
    ...(files.length === 1 ? { path: files[0]! } : {}),
    ...(options.projectPaths === undefined
      ? {}
      : { projectPaths: options.projectPaths }),
    diagnostic: {
      ...analyzerDiagnostic(
        "lint",
        options.operation ?? "collect",
        options.reason === "invalid-response"
          ? "invalid-response"
          : "execution",
      ),
      snapshot: options.side,
      ...(failure === undefined ? {} : { failure }),
    },
  });
}

/** One failure shape for collect and planFixes; a typed batch names its files. */
function lintBatchFailure(
  error: unknown,
  files: readonly string[],
  scope: LintBatchScope,
  reason: "execution" | "invalid-response",
  untypedMessage: string,
): Error {
  if (error instanceof CheckIncompleteError) return error;
  if (!files.some((path) => MANAGED_TYPESCRIPT_PATH.test(path)))
    return new Error(untypedMessage);
  return typedFailure({
    side: scope.side,
    ref: scope.ref,
    files,
    projectPaths: scope.projectPaths,
    reason,
    error,
    operation: scope.operation,
  });
}

async function prepareSide(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  target: CheckTarget,
  side: SnapshotSide,
  policyForFile: FilePolicyResolver,
  signal: AbortSignal,
  coverage: SnapshotProjectCoverage,
  snapshotRef?: string | null,
  operation: AnalyzerOperation = "collect",
  requestedPaths?: ReadonlySet<string>,
): Promise<PreparedLintSide | undefined> {
  signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  if (canonicalRoot !== inspection.snapshotRoot) {
    throw new Error("Managed lint analysis failed.");
  }
  const workspace = findWorkspace(inspection, target.relativeRoot);
  if (workspace === undefined) return undefined;
  const files = workspace.sourceFiles
    .filter((path) => requestedPaths === undefined || requestedPaths.has(path))
    .filter((path) => MANAGED_SOURCE_PATH.test(path))
    .sort(compareCodeUnits);
  if (files.length === 0) return undefined;
  const groups = groupFilesByRules(files, side, policyForFile, "lint");
  if (groups.length === 0) return undefined;
  const typescriptFiles = groups
    .flatMap(({ files: groupFiles }) => groupFiles)
    .filter((path) => MANAGED_TYPESCRIPT_PATH.test(path));
  if (typescriptFiles.length === 0) return { canonicalRoot, groups };

  if (workspace.tsconfigPaths.length === 0) {
    const blocking = typescriptFiles.filter(
      (path) =>
        policyForFile("lint", path, side).typeInformation === "required",
    );
    if (blocking.length === 0) {
      return {
        canonicalRoot,
        groups,
        coveredTypeScript: new Set<string>(),
      };
    }
  }

  try {
    const {
      programs,
      covered,
      projectPaths,
      files: projectFiles,
    } = await coverage.load(workspace, side);
    signal.throwIfAborted();
    const uncovered = typescriptFiles
      .filter((path) => !covered.has(path))
      .sort(compareCodeUnits);
    const uncoveredSet = new Set(uncovered);
    const blocking = await coverage.required(
      uncovered.filter(
        (path) =>
          policyForFile("lint", path, side).typeInformation === "required",
      ),
      workspace,
      side,
    );
    if (blocking.length > 0) {
      throw new CheckIncompleteError({
        code: "TYPED_LINT_PROJECT_MISMATCH",
        message:
          "Zedbee found TypeScript files that are not included in any loaded TypeScript project. Typed lint stopped because unrelated project settings could produce inaccurate results.",
        remediation:
          'Add these files to "files" or "include" in the correct tsconfig.json. If they belong to another project, ensure Zedbee can find that project\'s tsconfig.json. If they are intentionally outside a project, set checks.lint.typeInformation to "when-available" for those files to run basic lint instead.',
        path: blocking[0]!,
        paths: blocking,
        snapshot: side === "baseline" ? "last-commit" : "staged",
        projectPaths,
      });
    }
    return {
      canonicalRoot,
      groups: groups
        .map((group) => ({
          ...group,
          files: group.files.filter(
            (path) =>
              !uncoveredSet.has(path) ||
              policyForFile("lint", path, side).typeInformation ===
                "when-available",
          ),
        }))
        .filter((group) => group.files.length > 0),
      typedProject: { programs },
      coveredTypeScript: covered,
      projectPaths,
      files: projectFiles,
    };
  } catch (error) {
    if (error instanceof CheckIncompleteError) throw error;
    throw new CheckIncompleteError({
      code: "TYPED_LINT_SETUP_FAILED",
      message: `Typed lint could not build a usable project from this workspace's TypeScript configuration for the ${snapshotLabel(side, snapshotRef)}.`,
      remediation:
        "Verify that the failing snapshot contains a tsconfig.json covering its requested TypeScript files and all referenced configurations, then retry. For a commit comparison, check the configurations tracked in that commit.",
      paths: typescriptFiles,
      projectPaths: workspace.tsconfigPaths,
      diagnostic: {
        ...analyzerDiagnostic("lint", operation, "startup"),
        snapshot: side,
      },
    });
  }
}

function isLocationlessFatal(message: Linter.LintMessage): boolean {
  return (
    message.fatal === true &&
    (!Number.isSafeInteger(message.line) || message.line < 1)
  );
}

async function lintBatchObservations(
  prepared: PreparedLintSide,
  group: PreparedLintSide["groups"][number],
  batch: LintBatch,
  engineFactory: LintEslintEngineFactory,
  signal: AbortSignal,
  scope: LintBatchScope,
): Promise<Observation[]> {
  try {
    const engine = engineFactory(lintEngineOptions(prepared, group, batch));
    const results = await engine.lintFiles([...batch.files]);
    signal.throwIfAborted();
    const observations: Observation[] = [];
    for (const { file: path, result } of validatedBatchResults(
      prepared.canonicalRoot,
      batch.files,
      results,
    )) {
      if (
        MANAGED_TYPESCRIPT_PATH.test(path) &&
        result.messages.some(isLocationlessFatal)
      ) {
        throw typedFailure({
          side: scope.side,
          ref: scope.ref,
          files: [path],
          projectPaths: scope.projectPaths,
          reason: "parser",
        });
      }
      observations.push(
        ...result.messages.map((message) =>
          convertEslintMessage(path, message, prepared.canonicalRoot),
        ),
      );
    }
    return observations;
  } catch (error) {
    signal.throwIfAborted();
    throw lintBatchFailure(
      error,
      batch.files,
      scope,
      error instanceof InvalidEslintBatch ? "invalid-response" : "execution",
      "Managed lint analysis failed.",
    );
  }
}

/** Reads each observed file once, in bounded batches, sharing one registry. */
async function observedSourceFiles(
  prepared: PreparedLintSide,
  observations: readonly Observation[],
  signal: AbortSignal,
): Promise<Record<string, string>> {
  const paths = [
    ...new Set(
      observations.flatMap((observation) =>
        observation.location === undefined ? [] : [observation.location.file],
      ),
    ),
  ];
  const unread = paths.filter((path) => prepared.files?.[path] === undefined);
  const read = new Map<string, string>();
  if (unread.length > 0) {
    signal.throwIfAborted();
    const registry = await captureSnapshotRegistry(prepared.canonicalRoot);
    for (
      let start = 0;
      start < unread.length;
      start += LIMITS.concurrency.fileReads
    ) {
      signal.throwIfAborted();
      const batch = unread.slice(start, start + LIMITS.concurrency.fileReads);
      const settled = await Promise.allSettled(
        batch.map((path) => readContainedFile(registry, path)),
      );
      // The earliest failing path in observation order decides the error.
      for (const [index, result] of settled.entries()) {
        if (result.status === "rejected") throw result.reason;
        read.set(batch[index]!, result.value);
      }
    }
  }
  return Object.fromEntries(
    paths.map((path): [string, string] => [
      path,
      prepared.files?.[path] ?? read.get(path)!,
    ]),
  );
}

async function collectSide(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  target: CheckTarget,
  side: SnapshotSide,
  policyForFile: FilePolicyResolver,
  engineFactory: LintEslintEngineFactory,
  signal: AbortSignal,
  coverage: SnapshotProjectCoverage,
  snapshotRef?: string | null,
  requestedPaths?: ReadonlySet<string>,
  selected?: Set<string>,
): Promise<SnapshotLocationObservations> {
  const prepared = await prepareSide(
    snapshotRoot,
    inspection,
    target,
    side,
    policyForFile,
    signal,
    coverage,
    snapshotRef,
    "collect",
    requestedPaths,
  );
  if (prepared === undefined)
    return { observations: Object.freeze([]), files: {} };
  const scope: LintBatchScope = {
    side,
    ref: snapshotRef,
    projectPaths: prepared.projectPaths,
    operation: "collect",
  };
  const observations: Observation[] = [];
  for (const group of prepared.groups) {
    signal.throwIfAborted();
    for (const batch of lintBatches(prepared, group.files)) {
      if (selected !== undefined)
        for (const path of batch.files) selected.add(path);
      observations.push(
        ...(await lintBatchObservations(
          prepared,
          group,
          batch,
          engineFactory,
          signal,
          scope,
        )),
      );
    }
  }
  const files = await observedSourceFiles(prepared, observations, signal);
  return {
    observations: Object.freeze(
      observations.sort(
        (left, right) =>
          compareCodeUnits(left.identity, right.identity) ||
          compareCodeUnits(left.message, right.message),
      ),
    ),
    files,
  };
}

export function createLintAdapter(
  engineFactory: LintEslintEngineFactory = createManagedEslint,
): ObservationCheckAdapter {
  return {
    id: "lint",
    output: "observations",

    inspect: (context: import("../contract/adapter.js").InspectionContext) =>
      inspectManagedCheck("lint", context),

    async planFixes(context, findings) {
      if ("engine" in context.policy && context.policy.engine === "project")
        return [];
      const prepared = await prepareSide(
        context.snapshots.targetDir,
        context.targetInspection,
        context.target,
        "target",
        context.policyForFile,
        context.signal,
        createSnapshotProjectCoverage(context, "lint", undefined, "planFixes"),
        context.snapshots.targetRef,
        "planFixes",
      );
      if (prepared === undefined) return Object.freeze([]);
      const scope: LintBatchScope = {
        side: "target",
        ref: context.snapshots.targetRef,
        projectPaths: prepared.projectPaths,
        operation: "planFixes",
      };
      const candidates = [];
      for (const group of prepared.groups) {
        context.signal.throwIfAborted();
        for (const batch of lintBatches(prepared, group.files)) {
          try {
            candidates.push(
              ...(await planManagedEslintFixes(
                {
                  context,
                  checkId: "lint",
                  files: batch.files,
                  createEngine: () =>
                    engineFactory(lintEngineOptions(prepared, group, batch)),
                },
                findings,
              )),
            );
          } catch (error) {
            context.signal.throwIfAborted();
            throw lintBatchFailure(
              error,
              batch.files,
              scope,
              "execution",
              "Managed lint fix planning failed.",
            );
          }
        }
      }
      return Object.freeze(candidates);
    },

    async collect(context): Promise<CheckObservationSet> {
      if ("engine" in context.policy && context.policy.engine === "project")
        return collectProjectEslint(context);
      const dependencies = captureAnalysisDependencies(context);
      const coverage = createSnapshotProjectCoverage(
        context,
        "lint",
        dependencies,
      );
      const narrow = await isChangedSourceLintScope(context);
      const selected =
        context.baseComparison && narrow ? new Set<string>() : undefined;
      const classification =
        narrow ||
        context.changeSet.isEmpty ||
        context.mergeComparison ||
        context.policy.when === "always"
          ? undefined
          : await classifyCompilerChanges(context);
      const [baseline, target] = await settleSnapshotSides(
        () =>
          collectRenamedBaselines(context, (baselineTarget, paths) =>
            collectSide(
              context.snapshots.baselineDir,
              context.baselineInspection,
              baselineTarget,
              "baseline",
              context.policyForFile,
              engineFactory,
              context.signal,
              coverage,
              context.snapshots.baselineRef,
              paths ??
                (narrow
                  ? selectedChangedPaths(context, "lint", "baseline")
                  : undefined),
              selected,
            ),
          ),
        () =>
          collectSide(
            context.snapshots.targetDir,
            context.targetInspection,
            context.target,
            "target",
            context.policyForFile,
            engineFactory,
            context.signal,
            coverage,
            context.snapshots.targetRef,
            narrow
              ? selectedChangedPaths(context, "lint", "target")
              : undefined,
            selected,
          ),
        context.signal,
        isAnalyzerWorker(),
      );
      const dependencyInputs = dependencies.manifest();
      const workspace = findWorkspace(
        context.targetInspection,
        context.target.relativeRoot,
      );
      return {
        comparisonContext: verifyComparisonInputs(
          dependencies,
          context.config.reporting.diagnosticMessages,
        ),
        checkId: "lint",
        ...(context.baseComparison !== true && narrow
          ? {}
          : narrow
            ? {
                coverageEvidence: coverageEvidence("selected", selected ?? []),
              }
            : context.policy.when !== "always" &&
                !context.mergeComparison &&
                classification?.complete &&
                classification.broadPaths.size > 0
              ? {
                  coverageEvidence: coverageEvidence(
                    "trigger",
                    classification.broadPaths,
                  ),
                }
              : {}),
        ...(!narrow && !context.changeSet.isEmpty
          ? {
              scopeReason:
                context.policy.when === "always"
                  ? ("policy" as const)
                  : context.mergeComparison
                    ? ("merge" as const)
                    : classification?.complete &&
                        (classification.requiresBroadComparison ||
                          classification.localNpmInputs.size > 0 ||
                          classification.unclassifiedPaths.size > 0)
                      ? ("inputs" as const)
                      : ("unavailable" as const),
            }
          : {}),
        target: context.target,
        ...pairLocationObservations(baseline, target, context.changeSet),
        projectDelta:
          !context.changeSet.isEmpty &&
          workspace !== undefined &&
          ((await compilerInputRelevance(context, workspace)).relevant ||
            context.policy.when === "always"),
        ...(dependencyInputs === undefined ? {} : { dependencyInputs }),
      };
    },
  };
}

export const lintAdapter: ObservationCheckAdapter = createLintAdapter();
