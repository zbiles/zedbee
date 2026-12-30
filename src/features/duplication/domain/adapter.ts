import type { ResolvedDuplicationPolicy } from "../../../core/configuration/resolved-config.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { compareCloneOccurrences } from "./clone-comparison.js";
import {
  collectCloneReport,
  type SnapshotCloneReport,
} from "./clone-report.js";
import { isPercentage } from "./normalize-clone.js";
import {
  loadDuplicationSources,
  type DuplicationSourceIndex,
} from "./source-tokens.js";

type Sides<T> = readonly [baseline: T, target: T];

function settledValue<T>(result: PromiseSettledResult<T>): T {
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function collectReports(
  context: CheckRunContext,
  policy: ResolvedDuplicationPolicy,
): Promise<Sides<SnapshotCloneReport>> {
  const [baseline, target] = await Promise.allSettled([
    collectCloneReport(context, "baseline", policy),
    collectCloneReport(context, "target", policy),
  ]);
  return [settledValue(baseline), settledValue(target)];
}

function fragmentFiles({ report }: SnapshotCloneReport): readonly string[] {
  return [
    ...new Set(
      report.clones.flatMap((clone) => clone.fragments.map(({ file }) => file)),
    ),
  ];
}

/** Tokenize both sides: only files with clones, unless every file must match. */
async function loadSources(
  sides: Sides<SnapshotCloneReport>,
  fullInventory: boolean,
  signal: AbortSignal,
): Promise<Sides<DuplicationSourceIndex>> {
  const [baseline, target] = sides;
  const filesOf = (side: SnapshotCloneReport): readonly string[] =>
    fullInventory ? side.files : fragmentFiles(side);
  const baselineFiles = filesOf(baseline);
  const targetFiles = filesOf(target);
  const [baselineRegistry, targetRegistry] = await Promise.all([
    captureSnapshotRegistry(baseline.root, baselineFiles),
    captureSnapshotRegistry(target.root, targetFiles),
  ]);
  return Promise.all([
    loadDuplicationSources(baselineRegistry, baselineFiles, signal),
    loadDuplicationSources(targetRegistry, targetFiles, signal),
  ]);
}

async function collectDuplication(
  context: CheckRunContext,
): Promise<CheckObservationSet> {
  const policy = context.policy as ResolvedDuplicationPolicy;
  const { threshold } = policy;
  if (!isPercentage(threshold)) {
    throw new TypeError(
      "Duplication analysis requires a percentage threshold.",
    );
  }
  const sides = await collectReports(context, policy);
  const [baseline, target] = sides;
  if (
    target.report.percentage <= threshold ||
    target.report.clones.length === 0
  ) {
    return {
      checkId: "duplication",
      target: context.target,
      baselineObservations: [],
      targetObservations: [],
    };
  }
  const [baselineSources, targetSources] = await loadSources(
    sides,
    baseline.report.percentage <= threshold,
    context.signal,
  );
  return {
    checkId: "duplication",
    target: context.target,
    ...compareCloneOccurrences({
      baseline: { report: baseline.report, sources: baselineSources },
      target: { report: target.report, sources: targetSources },
      changes: context.changeSet,
      threshold,
      mode: policy.settings.mode,
    }),
  };
}

export const duplicationAdapter: ObservationCheckAdapter = {
  id: "duplication",
  output: "observations",
  inspect: (context: InspectionContext) =>
    inspectManagedCheck("duplication", context),
  async collect(context: CheckRunContext): Promise<CheckObservationSet> {
    try {
      return await collectDuplication(context);
    } catch (error) {
      throw new Error("Duplication analysis failed.", { cause: error });
    }
  },
};
