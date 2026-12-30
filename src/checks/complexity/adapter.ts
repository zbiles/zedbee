import { coverageEvidence } from "../../findings/coverage-evidence.js";
import { MANAGED_SOURCE_PATH } from "../../project/source-paths.js";
import { findWorkspace } from "../../project/workspace-owner.js";
import { sourceMoves, workspaceOwns } from "../results/source-moves.js";
import { inspectManagedCheck } from "../contract/applicability.js";
import { selectedChangedPaths } from "../project/changed-file-paths.js";
import { validatedBatchResults } from "../eslint/batch-results.js";
import { Linter, type Linter as LinterTypes } from "eslint";
import {
  collectMetricEntitySpans,
  type MetricEntitySpan,
} from "../../findings/attribution/entities.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { Observation } from "../../findings/types.js";
import { canonicalizeSnapshotRoot } from "../../project/snapshot-root.js";
import type { RepositoryInspection } from "../../project/types.js";
import type {
  FilePolicyResolver,
  SnapshotSide,
} from "../../configuration/file-policy.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../contract/adapter.js";
import type { CheckTarget } from "../../catalog/check-target.js";
import type { ResolvedComplexityPolicy } from "../../configuration/schema.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { createManagedEslint } from "../eslint/load-engine.js";
import { managedConfig } from "../eslint/managed-config.js";
import { analysisKey, analysisStore } from "../../findings/analysis-reuse.js";
import {
  parseComplexityMetric,
  type ComplexityMetricName,
} from "./metric-message.js";
import {
  pairClassMetricObservations,
  type ComplexitySnapshot,
} from "./pair-class-metrics.js";
import { COMPILER_SOURCE } from "../compiler/paths.js";

function lineStarts(source: string): readonly number[] {
  const starts = [0];
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1);
  }
  return starts;
}

type ComplexityCheckId = "cyclomaticComplexity" | "readabilityComplexity";

const METRIC_OBSERVATION: Readonly<
  Record<
    ComplexityMetricName,
    {
      readonly check: ComplexityCheckId;
      readonly message: string;
    }
  >
> = {
  "cyclomatic-complexity": {
    check: "cyclomaticComplexity",
    message: "Cyclomatic complexity metric.",
  },
  "readability-complexity": {
    check: "readabilityComplexity",
    message: "Readability complexity metric.",
  },
};

const metricObservations = Symbol("canonical complexity metrics");
const metricMessages = Symbol("in-memory complexity traversal");

function observationsFromMessages(
  file: string,
  source: string,
  messages: readonly LinterTypes.LintMessage[],
  limit?: number,
): readonly Observation[] {
  const store = analysisStore<readonly Observation[]>(metricObservations);
  const key =
    store === undefined ? undefined : analysisKey([file, source, messages]);
  let observations = key === undefined ? undefined : store!.get(key);
  if (observations === undefined) {
    observations = rawObservationsFromMessages(file, source, messages);
    if (key !== undefined)
      store!.set(
        key,
        observations,
        source.length * 4 + observations.length * 1024,
      );
  }
  return Object.freeze(
    observations.map((observation) => ({
      ...observation,
      ...(observation.entity === undefined
        ? {}
        : { entity: { ...observation.entity } }),
      ...(observation.metric === undefined
        ? {}
        : {
            metric: {
              ...observation.metric,
              ...(limit === undefined ? {} : { limit }),
            },
          }),
    })),
  );
}

/** Index syntax intervals once; queries visit only possible containing spans. */
function metricSpanLookup(spans: readonly MetricEntitySpan[], source: string) {
  const ordered = spans
    .map((span, ordinal) => ({
      span,
      ordinal,
      start: span.startOffset,
      end: span.endOffset,
    }))
    .sort(
      (left, right) => left.start - right.start || left.ordinal - right.ordinal,
    );
  const maxEnds: number[] = [];
  function build(node: number, start: number, end: number): number {
    if (end - start === 1) return (maxEnds[node] = ordered[start]!.end);
    const middle = (start + end) >>> 1;
    return (maxEnds[node] = Math.max(
      build(node * 2, start, middle),
      build(node * 2 + 1, middle, end),
    ));
  }
  if (ordered.length > 0) build(1, 0, ordered.length);
  return (offset: number): MetricEntitySpan | undefined => {
    let best: (typeof ordered)[number] | undefined;
    function containing(node: number, start: number, end: number): void {
      if (ordered[start]!.start > offset || maxEnds[node]! <= offset) return;
      if (end - start === 1) {
        const candidate = ordered[start]!;
        if (
          best === undefined ||
          candidate.end - candidate.start < best.end - best.start ||
          (candidate.end - candidate.start === best.end - best.start &&
            candidate.ordinal < best.ordinal)
        )
          best = candidate;
        return;
      }
      const middle = (start + end) >>> 1;
      containing(node * 2, start, middle);
      containing(node * 2 + 1, middle, end);
    }
    if (ordered.length > 0) containing(1, 0, ordered.length);
    if (best !== undefined) return best.span;
    // Declaration diagnostics can precede their function on the same line.
    let start = 0;
    let end = ordered.length;
    while (start < end) {
      const middle = (start + end) >>> 1;
      if (ordered[middle]!.start < offset) start = middle + 1;
      else end = middle;
    }
    const next = ordered[start];
    return next !== undefined &&
      !source.slice(offset, next.start).includes("\n")
      ? next.span
      : undefined;
  };
}

function rawObservationsFromMessages(
  file: string,
  source: string,
  messages: readonly LinterTypes.LintMessage[],
): readonly Observation[] {
  const spanAt = metricSpanLookup(
    collectMetricEntitySpans(source, file),
    source,
  );
  if (messages.some((message) => message.fatal === true)) {
    throw new Error("Complexity analysis failed.");
  }
  const starts = lineStarts(source);
  const hotspots = new Map<string, { line: number; cost: number }>();
  for (const message of messages) {
    if (
      message.ruleId !== "zedbee/cyclomatic-hotspot" ||
      message.line === undefined ||
      message.column === undefined
    )
      continue;
    const match = /^zedbee-cyclomatic-hotspot:(\d+):(\d+)$/u.exec(
      message.message,
    );
    const offset =
      (starts[message.line - 1] ?? source.length) + message.column - 1;
    const span = spanAt(offset);
    if (match && span) {
      const candidate = { line: Number(match[1]), cost: Number(match[2]) };
      const previous = hotspots.get(span.entity.identity);
      if (
        candidate.cost > 0 &&
        (previous === undefined ||
          candidate.cost > previous.cost ||
          (candidate.cost === previous.cost && candidate.line < previous.line))
      )
        hotspots.set(span.entity.identity, candidate);
    }
  }
  const mapped = messages.flatMap((message): Observation[] => {
    const metric = parseComplexityMetric(message);
    if (metric === undefined) return [];
    if (message.line === undefined || message.column === undefined) {
      throw new Error("Complexity analysis failed.");
    }
    const offset =
      (starts[message.line - 1] ?? source.length) + message.column - 1;
    const span = spanAt(offset);
    if (span === undefined)
      throw new Error("Complexity metric had no canonical syntax entity.");
    const { check, message: text } = METRIC_OBSERVATION[metric.name];
    const readability = /^zedbee-readability:\d+:(\d+):(\d+)$/u.exec(
      message.message,
    );
    const hotspot =
      metric.name === "cyclomatic-complexity"
        ? hotspots.get(span.entity.identity)
        : readability
          ? { line: Number(readability[1]), cost: Number(readability[2]) }
          : undefined;
    return [
      {
        check,
        rule: metric.name,
        identity: span.entity.identity,
        severity: "error",
        message:
          hotspot && hotspot.line > 0 && hotspot.cost > 0
            ? `${text} Largest ${metric.name === "cyclomatic-complexity" ? "branch" : "decision"} at line ${hotspot.line} (+${hotspot.cost}).`
            : text,
        location: {
          file,
          startLine: span.entity.startLine,
          endLine: span.entity.endLine,
        },
        entity: {
          kind: span.entity.kind,
          name: span.entity.name,
          file: span.entity.file,
        },
        metric: {
          name: metric.name,
          value: metric.value,
        },
      },
    ];
  });
  const unique = new Map<string, Observation>();
  for (const observation of mapped) {
    const key = `${observation.check}:${observation.rule}:${observation.identity}`;
    const previous = unique.get(key);
    if (
      previous !== undefined &&
      !observation.identity.includes("/member-role=field/")
    ) {
      throw new Error(
        "Complexity metrics did not have unique canonical entities.",
      );
    }
    // ESLint can expose both a class-field initializer code path and its arrow
    // function. They are one source-level entity; retain the conservative max.
    if (
      previous === undefined ||
      (observation.metric?.value ?? 0) > (previous.metric?.value ?? 0)
    ) {
      unique.set(key, observation);
    }
  }
  return Object.freeze(
    [...unique.values()].sort(
      (left, right) =>
        compareCodeUnits(left.identity, right.identity) ||
        compareCodeUnits(left.rule, right.rule),
    ),
  );
}

export async function collectComplexityObservations(
  file: string,
  source: string,
  limit?: number,
): Promise<readonly Observation[]> {
  const store =
    analysisStore<readonly LinterTypes.LintMessage[]>(metricMessages);
  const key =
    store === undefined
      ? undefined
      : analysisKey([process.cwd(), file, source]);
  let messages = key === undefined ? undefined : store!.get(key);
  if (messages === undefined) {
    const linter = new Linter({ configType: "flat" });
    messages = linter.verify(
      source,
      [...managedConfig({ mode: "complexity", managedIgnores: [] })],
      { filename: file },
    );
    if (key !== undefined)
      store!.set(key, messages, source.length * 4 + messages.length * 1024);
  }
  return observationsFromMessages(file, source, messages, limit);
}

function candidateSourcePaths(
  inspection: RepositoryInspection,
  target: CheckTarget,
  side: SnapshotSide,
  selectedPaths: ReadonlySet<string>,
): Set<string> {
  const workspace = findWorkspace(inspection, target.relativeRoot);
  const candidates = new Set(workspace?.sourceFiles ?? []);
  if (side === "baseline") {
    for (const owner of inspection.workspaces) {
      for (const file of owner.sourceFiles) {
        if (selectedPaths.has(file)) candidates.add(file);
      }
    }
  }
  return candidates;
}

function complexityFileLimits(
  candidates: Iterable<string>,
  checkId: ComplexityCheckId,
  side: SnapshotSide,
  selectedPaths: ReadonlySet<string>,
  policyForFile: FilePolicyResolver,
): Map<string, number> {
  const limits = new Map<string, number>();
  for (const path of candidates) {
    if (!MANAGED_SOURCE_PATH.test(path)) continue;
    const policy = policyForFile(checkId, path, side);
    if (
      policy.severity === "off" ||
      !(selectedPaths.has(path) || policy.when === "always")
    ) {
      continue;
    }
    limits.set(path, (policy as ResolvedComplexityPolicy).max);
  }
  return limits;
}

function fileMetricObservations(
  file: string,
  source: string,
  messages: readonly LinterTypes.LintMessage[],
  metricName: ComplexityMetricName,
  limit: number,
): Observation[] {
  return observationsFromMessages(file, source, messages, limit).filter(
    ({ metric }) => metric?.name === metricName,
  );
}

async function collectSide(
  snapshotRoot: string,
  inspection: RepositoryInspection,
  target: CheckTarget,
  checkId: ComplexityCheckId,
  metricName: ComplexityMetricName,
  policyForFile: FilePolicyResolver,
  side: SnapshotSide,
  selectedPaths: ReadonlySet<string>,
  evidence?: string[],
): Promise<ComplexitySnapshot> {
  const canonicalRoot = await canonicalizeSnapshotRoot(snapshotRoot);
  if (canonicalRoot !== inspection.snapshotRoot)
    throw new Error("Complexity analysis failed.");
  const candidates = candidateSourcePaths(
    inspection,
    target,
    side,
    selectedPaths,
  );
  const limits = complexityFileLimits(
    candidates,
    checkId,
    side,
    selectedPaths,
    policyForFile,
  );
  const files = [...limits.keys()].sort(compareCodeUnits);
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
    if (result.messages.length === 0) continue;
    if (result.source === undefined)
      throw new Error("Complexity analysis failed.");
    sources[file] = result.source;
    try {
      observations.push(
        ...fileMetricObservations(
          file,
          result.source,
          result.messages,
          metricName,
          limits.get(file) ?? Number.POSITIVE_INFINITY,
        ),
      );
    } catch (error) {
      throw new CheckIncompleteError({
        code: "COMPLEXITY_FILE_ANALYSIS_FAILED",
        message: `Complexity analysis could not complete for a source file: ${error instanceof Error ? error.message : String(error)}`,
        path: file,
        remediation:
          "Verify that the file contains valid JavaScript or TypeScript, then retry. If the project accepts the syntax, report a Zedbee analyzer compatibility issue.",
      });
    }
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

function createComplexityAdapter(
  id: ComplexityCheckId,
  metricName: ComplexityMetricName,
): ObservationCheckAdapter {
  return {
    id,
    output: "observations",
    inspect: (context: import("../contract/adapter.js").InspectionContext) =>
      inspectManagedCheck(id, context),
    async collect(context: CheckRunContext): Promise<CheckObservationSet> {
      try {
        context.signal.throwIfAborted();
        const moves = await sourceMoves(context, id, { crossFileOnly: true });
        const donorPaths = new Set(
          selectedChangedPaths(context, id, "baseline"),
        );
        for (const pair of moves.pairs) {
          if (workspaceOwns(context, "target", pair.target.entity.file))
            donorPaths.add(pair.baseline.entity.file);
        }
        const evidence =
          context.baseComparison === true ? ([] as string[]) : undefined;
        const [baselineSide, targetSide] = await Promise.allSettled([
          collectSide(
            context.snapshots.baselineDir,
            context.baselineInspection,
            context.target,
            id,
            metricName,
            context.policyForFile,
            "baseline",
            donorPaths,
            evidence,
          ),
          collectSide(
            context.snapshots.targetDir,
            context.targetInspection,
            context.target,
            id,
            metricName,
            context.policyForFile,
            "target",
            selectedChangedPaths(context, id, "target"),
            evidence,
          ),
        ]);
        if (baselineSide.status === "rejected") throw baselineSide.reason;
        if (targetSide.status === "rejected") throw targetSide.reason;
        const baseline = baselineSide.value;
        const target = targetSide.value;
        const movedIdentities = new Set(
          moves.pairs
            .filter(
              (pair) => pair.baseline.entity.file !== pair.target.entity.file,
            )
            .map((pair) => pair.baseline.entity.identity),
        );
        const paired = pairClassMetricObservations(
          {
            ...baseline,
            observations: baseline.observations.filter(
              (observation) => !movedIdentities.has(observation.identity),
            ),
          },
          target,
          context.changeSet,
        );
        return {
          checkId: id,
          ...(evidence === undefined
            ? {}
            : { coverageEvidence: coverageEvidence("selected", evidence) }),
          target: context.target,
          ...paired,
          baselineObservations: [
            ...paired.baselineObservations,
            ...baseline.observations.filter((observation) =>
              movedIdentities.has(observation.identity),
            ),
          ],
        };
      } catch (error) {
        if (error instanceof CheckIncompleteError) throw error;
        throw new Error("Complexity analysis failed.", { cause: error });
      }
    },
  };
}

export const cyclomaticComplexityAdapter = createComplexityAdapter(
  "cyclomaticComplexity",
  "cyclomatic-complexity",
);
export const readabilityComplexityAdapter = createComplexityAdapter(
  "readabilityComplexity",
  "readability-complexity",
);
export const complexityAdapters = Object.freeze([
  cyclomaticComplexityAdapter,
  readabilityComplexityAdapter,
]);
