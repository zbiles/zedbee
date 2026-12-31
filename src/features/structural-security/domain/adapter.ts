import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import type {
  Observation,
  StructuralParseFailure,
} from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import {
  capturedSourceInput,
  capturedSourceRegistry,
  hasAnalysisSourceCapture,
} from "../../../core/files/source-capture.js";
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
import { checkedVersion } from "../../../core/checks/project/checked-version.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { needsOldSide } from "../../../core/checks/results/needs-old-side.js";
import { collectStructuralSecurityObservations } from "./collect-observations.js";
import { structuralParseReason } from "../../../core/checks/failures/structural-parse-failures.js";
import { StructuralParseError } from "./parser.js";

interface FailureCollection {
  files: StructuralParseFailure[];
  omitted: number;
}

/** One check run, gathering evidence across both sides. */
interface AnalysisRun {
  readonly context: CheckRunContext;
  readonly evidence: string[] | undefined;
}

function parseFailure(
  context: CheckRunContext,
  file: string,
  side: SnapshotSide,
  error: unknown,
): StructuralParseFailure {
  if (!(error instanceof StructuralParseError)) throw error;
  const { position } = error;
  return {
    path: file,
    snapshot: checkedVersion(context, side),
    ...position,
    reason: structuralParseReason(
      position.typescriptCode,
      position.expectedToken,
    ),
  };
}

function recordFailure(
  failures: FailureCollection,
  failure: StructuralParseFailure,
): void {
  if (failures.files.length === LIMITS.results.parseFailures)
    failures.omitted++;
  else failures.files.push(failure);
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
  const failures: FailureCollection = { files: [], omitted: 0 };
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
      recordFailure(failures, parseFailure(context, file, side, error));
    }
  }
  requireParsed(failures);
  return Object.freeze(
    observations.sort((left, right) =>
      compareCodeUnits(left.identity, right.identity),
    ),
  );
}

async function collectStructuralSecurity(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const run: AnalysisRun = {
    context,
    evidence: context.baseComparison === true ? [] : undefined,
  };
  const targetObservations = await collectSide(run, "target");
  const baselineObservations = needsOldSide(context, targetObservations)
    ? await collectSide(run, "baseline")
    : [];
  if (context.signal.aborted)
    throw new Error("Structural security analysis failed.");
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
