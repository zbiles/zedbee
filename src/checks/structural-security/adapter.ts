import { LIMITS } from "../../settings/limits.js";
import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { MANAGED_SOURCE_PATH } from "../../project/source-paths.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import { selectedChangedPaths } from "../project/changed-file-paths.js";
import type { FilePolicyResolver } from "../../configuration/file-policy.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type {
  Observation,
  StructuralParseFailure,
} from "../../findings/types.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import { readContainedFile } from "../../project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../project/capture-snapshot-registry.js";
import {
  capturedSourceInput,
  capturedSourceRegistry,
  hasAnalysisSourceCapture,
} from "../../project/source-capture.js";
import type { RepositoryInspection } from "../../project/types.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { COMPILER_SOURCE } from "../compiler/paths.js";
import { collectStructuralSecurityObservations } from "./rules.js";

import { StructuralParseError } from "./parser.js";
import { structuralParseReason } from "./parse-failures.js";

interface FailureCollection {
  files: StructuralParseFailure[];
  omitted: number;
}

function structuralSecurityFiles(
  inspection: RepositoryInspection,
  target: CheckTarget,
  side: StructuralParseFailure["snapshot"],
  selectedPaths: ReadonlySet<string>,
  policyForFile: FilePolicyResolver,
): string[] {
  const workspace = findWorkspace(inspection, target.relativeRoot);
  const candidates = new Set(workspace?.sourceFiles ?? []);
  if (side === "baseline") {
    for (const owner of inspection.workspaces) {
      for (const file of owner.sourceFiles) {
        if (selectedPaths.has(file)) candidates.add(file);
      }
    }
  }
  return [...candidates]
    .filter((file) => MANAGED_SOURCE_PATH.test(file))
    .filter((file) => {
      const policy = policyForFile(
        "structuralSecurity",
        file,
        side === "baseline" ? "baseline" : "target",
      );
      return (
        policy.severity !== "off" &&
        (selectedPaths.has(file) || policy.when === "always")
      );
    })
    .sort(compareCodeUnits);
}

function recordParseFailure(
  failures: FailureCollection,
  file: string,
  side: StructuralParseFailure["snapshot"],
  error: unknown,
): void {
  if (!(error instanceof StructuralParseError)) throw error;
  if (failures.files.length === LIMITS.results.parseFailures) {
    failures.omitted++;
    return;
  }
  failures.files.push({
    path: file,
    snapshot: side,
    ...error.position,
    reason: structuralParseReason(
      error.position.typescriptCode,
      error.position.expectedToken,
    ),
  });
}

async function collectSide(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  target: CheckTarget,
  signal: AbortSignal,
  side: StructuralParseFailure["snapshot"],
  selectedPaths: ReadonlySet<string>,
  policyForFile: FilePolicyResolver,
  failures: FailureCollection,
  evidence?: string[],
): Promise<readonly Observation[]> {
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  if (canonicalRoot !== inspection.snapshotRoot)
    throw new Error("Structural security analysis failed.");
  const files = structuralSecurityFiles(
    inspection,
    target,
    side,
    selectedPaths,
    policyForFile,
  );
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
    signal.throwIfAborted();
    const source = await readContainedFile(
      capturedSourceRegistry(canonicalRoot, [file]) ?? liveRegistry,
      file,
    );
    signal.throwIfAborted();
    try {
      observations.push(...collectStructuralSecurityObservations(file, source));
    } catch (error) {
      recordParseFailure(failures, file, side, error);
    }
  }
  return Object.freeze(
    observations.sort((left, right) =>
      compareCodeUnits(left.identity, right.identity),
    ),
  );
}

export const structuralSecurityAdapter: ObservationCheckAdapter = {
  id: "structuralSecurity",
  output: "observations",
  inspect: (context: import("../contract/adapter.js").InspectionContext) =>
    inspectManagedCheck("structuralSecurity", context),
  async collect(context: CheckRunContext): Promise<CheckObservationSet> {
    try {
      const failures: FailureCollection = { files: [], omitted: 0 };
      const evidence =
        context.baseComparison === true ? ([] as string[]) : undefined;
      const baselineObservations = await collectSide(
        context.snapshots.baselineDir,
        context.baselineInspection,
        context.target,
        context.signal,
        "baseline",
        selectedChangedPaths(context, "structuralSecurity", "baseline"),
        context.policyForFile,
        failures,
        evidence,
      );
      const targetObservations = await collectSide(
        context.snapshots.targetDir,
        context.targetInspection,
        context.target,
        context.signal,
        context.snapshots.targetRef === "index" ? "staged" : "target",
        selectedChangedPaths(context, "structuralSecurity", "target"),
        context.policyForFile,
        failures,
        evidence,
      );
      if (context.signal.aborted)
        throw new Error("Structural security analysis failed.");
      const first = failures.files[0];
      if (first !== undefined) {
        const count = failures.files.length + failures.omitted;
        const side = first.snapshot;
        throw new CheckIncompleteError({
          code: "STRUCTURAL_SECURITY_PARSE_FAILED",
          message:
            count === 1
              ? `Structural security could not parse a ${side} source file.`
              : `Structural security could not parse ${count} source file versions.`,
          path: first.path,
          paths: failures.files.map(({ path }) => path),
          parseFailures: failures,
          remediation:
            "Verify that this file uses valid JavaScript or TypeScript syntax, then retry. If the project accepts this syntax, report a Zedbee parser compatibility issue.",
        });
      }
      return {
        checkId: "structuralSecurity",
        ...(evidence === undefined
          ? {}
          : { coverageEvidence: coverageEvidence("selected", evidence) }),
        target: context.target,
        baselineObservations,
        targetObservations,
      };
    } catch (error) {
      if (error instanceof CheckIncompleteError) throw error;
      throw new Error("Structural security analysis failed.", { cause: error });
    }
  },
};
