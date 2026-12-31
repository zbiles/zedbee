import { defined } from "../../../shared/defined.js";
import type { Linter } from "eslint";
import {
  analysisKey,
  analysisStore,
} from "../../../core/findings/analysis-reuse.js";
import {
  collectMetricEntitySpans,
  type MetricEntitySpan,
} from "../../../core/findings/attribution/entities.js";
import type { Observation } from "../../../core/findings/types.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { scriptLineStarts } from "../../../shared/line-starts.js";
import {
  parseComplexityMetric,
  parseCyclomaticHotspot,
  parseReadabilityHotspot,
  type ComplexityMetricName,
  type Hotspot,
} from "../../managed-eslint/index.js";
import { metricSpanLookup } from "./metric-span-lookup.js";

export const ANALYSIS_FAILED = "Complexity analysis failed.";

export type ComplexityCheckId =
  "cyclomaticComplexity" | "readabilityComplexity";

const METRIC_OBSERVATION: Readonly<
  Record<
    ComplexityMetricName,
    {
      readonly check: ComplexityCheckId;
      readonly message: string;
      readonly hotspot: string;
    }
  >
> = {
  "cyclomatic-complexity": {
    check: "cyclomaticComplexity",
    message: "Cyclomatic complexity metric.",
    hotspot: "branch",
  },
  "readability-complexity": {
    check: "readabilityComplexity",
    message: "Readability complexity metric.",
    hotspot: "decision",
  },
};

const metricObservations = Symbol("canonical complexity metrics");

type SpanAt = (line: number, column: number) => MetricEntitySpan | undefined;

function createSpanLookup(file: string, source: string): SpanAt {
  const spanAt = metricSpanLookup(
    collectMetricEntitySpans(source, file),
    source,
  );
  const starts = scriptLineStarts(source);
  return (line, column) =>
    spanAt((starts[line - 1] ?? source.length) + column - 1);
}

/** The costliest branch reported inside each entity, earliest line first. */
function cyclomaticHotspots(
  messages: readonly Linter.LintMessage[],
  spanAt: SpanAt,
): ReadonlyMap<string, Hotspot> {
  const hotspots = new Map<string, Hotspot>();
  for (const message of messages) {
    if (message.line === undefined || message.column === undefined) continue;
    const candidate = parseCyclomaticHotspot(message);
    if (candidate === undefined || candidate.cost <= 0) continue;
    const span = spanAt(message.line, message.column);
    if (span === undefined) continue;
    const previous = hotspots.get(span.entity.identity);
    if (
      previous === undefined ||
      candidate.cost > previous.cost ||
      (candidate.cost === previous.cost && candidate.line < previous.line)
    )
      hotspots.set(span.entity.identity, candidate);
  }
  return hotspots;
}

function metricText(name: ComplexityMetricName, hotspot?: Hotspot): string {
  const { message, hotspot: kind } = METRIC_OBSERVATION[name];
  return hotspot && hotspot.line > 0 && hotspot.cost > 0
    ? `${message} Largest ${kind} at line ${hotspot.line} (+${hotspot.cost}).`
    : message;
}

function metricObservation(
  file: string,
  message: Linter.LintMessage,
  spanAt: SpanAt,
  hotspots: ReadonlyMap<string, Hotspot>,
): Observation | undefined {
  const metric = parseComplexityMetric(message);
  if (metric === undefined) return undefined;
  if (message.line === undefined || message.column === undefined) {
    throw new Error(ANALYSIS_FAILED);
  }
  const span = spanAt(message.line, message.column);
  if (span === undefined)
    throw new Error("Complexity metric had no canonical syntax entity.");
  const { entity } = span;
  const hotspot =
    metric.name === "cyclomatic-complexity"
      ? hotspots.get(entity.identity)
      : parseReadabilityHotspot(message.message);
  return {
    check: METRIC_OBSERVATION[metric.name].check,
    rule: metric.name,
    identity: entity.identity,
    severity: "error",
    message: metricText(metric.name, hotspot),
    location: { file, startLine: entity.startLine, endLine: entity.endLine },
    entity: { kind: entity.kind, name: entity.name, file: entity.file },
    metric: { name: metric.name, value: metric.value },
  };
}

function uniqueByEntity(
  observations: Iterable<Observation>,
): Iterable<Observation> {
  const unique = new Map<string, Observation>();
  for (const observation of observations) {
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
  return unique.values();
}

function rawObservations(
  file: string,
  source: string,
  messages: readonly Linter.LintMessage[],
): readonly Observation[] {
  const spanAt = createSpanLookup(file, source);
  if (messages.some((message) => message.fatal === true)) {
    throw new Error(ANALYSIS_FAILED);
  }
  const hotspots = cyclomaticHotspots(messages, spanAt);
  const mapped: Observation[] = [];
  for (const message of messages) {
    const observation = metricObservation(file, message, spanAt, hotspots);
    if (observation !== undefined) mapped.push(observation);
  }
  return Object.freeze(
    [...uniqueByEntity(mapped)].sort(
      (left, right) =>
        compareCodeUnits(left.identity, right.identity) ||
        compareCodeUnits(left.rule, right.rule),
    ),
  );
}

/** A caller's own copy, since retained observations are shared. */
function copyWithLimit(observation: Observation, limit?: number): Observation {
  return {
    ...observation,
    ...(observation.entity === undefined
      ? {}
      : { entity: { ...observation.entity } }),
    ...(observation.metric === undefined
      ? {}
      : {
          metric: {
            ...observation.metric,
            ...defined({ limit }),
          },
        }),
  };
}

/** Map the metric rules' messages for one file to canonical entities. */
export function observationsFromMessages(
  file: string,
  source: string,
  messages: readonly Linter.LintMessage[],
  limit?: number,
): readonly Observation[] {
  const store = analysisStore<readonly Observation[]>(metricObservations);
  const key =
    store === undefined ? undefined : analysisKey([file, source, messages]);
  let observations = key === undefined ? undefined : store!.get(key);
  if (observations === undefined) {
    observations = rawObservations(file, source, messages);
    if (key !== undefined)
      store!.set(
        key,
        observations,
        source.length * 4 + observations.length * 1024,
      );
  }
  return Object.freeze(
    observations.map((observation) => copyWithLimit(observation, limit)),
  );
}
