import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import type {
  Observation,
  StructuralParseFailure,
} from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/project/snapshot-root.js";
import { readContainedFile } from "../../../core/project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import {
  capturedSourceInput,
  capturedSourceRegistry,
  hasAnalysisSourceCapture,
} from "../../../core/project/source-capture.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { selectedChangedPaths } from "../../../core/checks/project/changed-file-paths.js";
import { selectManagedSources } from "../../../core/checks/project/managed-source-selection.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { collectStructuralSecurityObservations } from "./collect-observations.js";
import { structuralParseReason } from "../../../core/checks/failures/structural-parse-failures.js";
import { StructuralParseError } from "./parser.js";

interface FailureCollection {
  files: StructuralParseFailure[];
  omitted: number;
}

/** One check run, gathering failures and evidence across both sides. */
interface AnalysisRun {
  readonly context: CheckRunContext;
  readonly failures: FailureCollection;
  readonly evidence: string[] | undefined;
}

function recordParseFailure(
  { context, failures }: AnalysisRun,
  file: string,
  side: SnapshotSide,
  error: unknown,
): void {
  if (!(error instanceof StructuralParseError)) throw error;
  if (failures.files.length === LIMITS.results.parseFailures) {
    failures.omitted++;
    return;
  }
  failures.files.push({
    path: file,
    snapshot:
      side === "target" && context.snapshots.targetRef === "index"
        ? "staged"
        : side,
    ...error.position,
    reason: structuralParseReason(
      error.position.typescriptCode,
      error.position.expectedToken,
    ),
  });
}

function selectedFiles(
  context: CheckRunContext,
  side: SnapshotSide,
): readonly string[] {
  return [
    ...selectManagedSources({
      checkId: "structuralSecurity",
      inspection:
        side === "baseline"
          ? context.baselineInspection
          : context.targetInspection,
      target: context.target,
      side,
      selectedPaths: selectedChangedPaths(context, "structuralSecurity", side),
      policyForFile: context.policyForFile,
    }).keys(),
  ];
}

async function collectSide(
  run: AnalysisRun,
  side: SnapshotSide,
): Promise<readonly Observation[]> {
  const { context, evidence } = run;
  const baseline = side === "baseline";
  const { snapshotRoot } = baseline
    ? context.baselineInspection
    : context.targetInspection;
  const canonicalRoot = await canonicalizeSnapshotRoot(
    baseline ? context.snapshots.baselineDir : context.snapshots.targetDir,
  );
  if (canonicalRoot !== snapshotRoot)
    throw new Error("Structural security analysis failed.");
  const files = selectedFiles(context, side);
  if (evidence !== undefined) for (const file of files) evidence.push(file);
  const liveRegistry = await captureSnapshotRegistry(
    canonicalRoot,
    hasAnalysisSourceCapture()
      ? files.filter(
          (file) => capturedSourceInput(canonicalRoot, file) === undefined,
        )
      : files,
  );
  const observations: Observation[] = [];
  for (const file of files) {
    context.signal.throwIfAborted();
    const source = await readContainedFile(
      capturedSourceRegistry(canonicalRoot, [file]) ?? liveRegistry,
      file,
    );
    context.signal.throwIfAborted();
    try {
      observations.push(...collectStructuralSecurityObservations(file, source));
    } catch (error) {
      recordParseFailure(run, file, side, error);
    }
  }
  return Object.freeze(
    observations.sort((left, right) =>
      compareCodeUnits(left.identity, right.identity),
    ),
  );
}

function requireParsed(failures: FailureCollection): void {
  const first = failures.files[0];
  if (first === undefined) return;
  const count = failures.files.length + failures.omitted;
  throw new CheckIncompleteError({
    code: "STRUCTURAL_SECURITY_PARSE_FAILED",
    message:
      count === 1
        ? `Structural security could not parse a ${first.snapshot} source file.`
        : `Structural security could not parse ${count} source file versions.`,
    path: first.path,
    paths: failures.files.map(({ path }) => path),
    parseFailures: failures,
    remediation:
      "Verify that this file uses valid JavaScript or TypeScript syntax, then retry. If the project accepts this syntax, report a Zedbee parser compatibility issue.",
  });
}

async function collectStructuralSecurity(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const run: AnalysisRun = {
    context,
    failures: { files: [], omitted: 0 },
    evidence: context.baseComparison === true ? [] : undefined,
  };
  const baselineObservations = await collectSide(run, "baseline");
  const targetObservations = await collectSide(run, "target");
  if (context.signal.aborted)
    throw new Error("Structural security analysis failed.");
  requireParsed(run.failures);
  return {
    checkId: "structuralSecurity",
    ...(run.evidence === undefined
      ? {}
      : { coverageEvidence: coverageEvidence("selected", run.evidence) }),
    target: context.target,
    baselineObservations,
    targetObservations,
  };
}

export const structuralSecurityAdapter: ObservationCheckAdapter = {
  id: "structuralSecurity",
  output: "observations",
  inspect: (context: InspectionContext) =>
    inspectManagedCheck("structuralSecurity", context),
  async collect(context: CheckRunContext): Promise<CheckObservationSet> {
    try {
      return await collectStructuralSecurity(context);
    } catch (error) {
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error("Structural security analysis failed.", { cause: error });
    }
  },
};
