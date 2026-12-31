import type { Linter } from "eslint";
import type { SnapshotSide } from "../../../core/configuration/file-policy.js";
import type { Observation } from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import {
  validatedBatchResults,
  createManagedEslint,
  type ComplexityMetricName,
} from "../../managed-eslint/index.js";
import { selectManagedSources } from "../../../core/checks/project/managed-source-selection.js";
import { checkedVersion } from "../../../core/checks/project/checked-version.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import {
  observationsFromMessages,
  type ComplexityCheckId,
  ANALYSIS_FAILED,
} from "./metric-observations.js";
import type { ComplexitySnapshot } from "./pair-class-metrics.js";

export interface ComplexityMetric {
  readonly checkId: ComplexityCheckId;
  readonly name: ComplexityMetricName;
}

function fileObservations(
  file: string,
  result: {
    readonly source: string;
    readonly messages: readonly Linter.LintMessage[];
  },
  {
    metricName,
    limit,
    snapshot,
  }: {
    readonly metricName: ComplexityMetricName;
    readonly limit: number;
    readonly snapshot: string;
  },
): Observation[] {
  try {
    return observationsFromMessages(
      file,
      result.source,
      result.messages,
      limit,
    ).filter(({ metric }) => metric?.name === metricName);
  } catch (error) {
    throw new CheckIncompleteError({
      code: "COMPLEXITY_FILE_ANALYSIS_FAILED",
      message: `Complexity analysis could not complete for a ${snapshot} source file: ${error instanceof Error ? error.message : String(error)}`,
      path: file,
      remediation:
        "Verify that the file contains valid JavaScript or TypeScript, then retry. If the project accepts the syntax, report a Zedbee analyzer compatibility issue.",
    });
  }
}

/** Measure one snapshot's selected files, noting each in `evidence`. */
export async function collectSnapshotMetrics(
  context: CheckRunContext,
  {
    side,
    metric,
    selectedPaths,
    evidence,
  }: {
    readonly side: SnapshotSide;
    readonly metric: ComplexityMetric;
    readonly selectedPaths: ReadonlySet<string>;
    readonly evidence?: string[] | undefined;
  },
): Promise<ComplexitySnapshot> {
  const baseline = side === "baseline";
  const inspection = baseline
    ? context.baselineInspection
    : context.targetInspection;
  const canonicalRoot = await canonicalizeSnapshotRoot(
    baseline ? context.snapshots.baselineDir : context.snapshots.targetDir,
  );
  if (canonicalRoot !== inspection.snapshotRoot)
    throw new Error(ANALYSIS_FAILED);
  const policies = selectManagedSources({
    checkId: metric.checkId,
    inspection,
    target: context.target,
    side,
    selectedPaths,
    policyForFile: context.policyForFile,
  });
  const files = [...policies.keys()];
  if (evidence !== undefined) for (const file of files) evidence.push(file);
  if (files.length === 0) return { observations: [], files: {} };
  const engine = createManagedEslint({
    cwd: canonicalRoot,
    mode: "complexity",
    managedIgnores: [],
  });
  const results = await engine.lintFiles(files);
  const observations: Observation[] = [];
  const sources: Record<string, string> = {};
  for (const { file, result } of validatedBatchResults(
    canonicalRoot,
    files,
    results,
  )) {
    const { source, messages } = result;
    if (messages.length === 0) continue;
    if (source === undefined) throw new Error(ANALYSIS_FAILED);
    sources[file] = source;
    const limit = policies.get(file)?.max ?? Number.POSITIVE_INFINITY;
    for (const observation of fileObservations(
      file,
      { source, messages },
      {
        metricName: metric.name,
        limit,
        snapshot: checkedVersion(context, side),
      },
    ))
      observations.push(observation);
  }
  return {
    observations: Object.freeze(
      observations.sort((left, right) =>
        compareCodeUnits(left.identity, right.identity),
      ),
    ),
    files: sources,
  };
}
