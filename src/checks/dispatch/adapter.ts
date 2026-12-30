import { displayLabel, displayProse } from "../../shared/display-text.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type {
  CheckAdapter,
  CheckApplicability,
  ObservationCheckAdapter,
  LegacyCheckResultAdapter,
  PythonCheckAdapter,
  CheckFixProvider,
} from "../contract/adapter.js";
import {
  type CheckTarget,
  sanitizeCheckTarget,
} from "../../catalog/check-target.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { isCanonicalText } from "../../shared/canonical-text.js";

export type AdapterSnapshot =
  | Readonly<{
      id: string;
      output: "python";
      inspect: PythonCheckAdapter["inspect"];
      runPython: PythonCheckAdapter["runPython"];
      planFixes?: CheckFixProvider;
    }>
  | Readonly<{
      id: string;
      output: "observations";
      inspect: ObservationCheckAdapter["inspect"];
      collect: ObservationCheckAdapter["collect"];
      planFixes?: CheckFixProvider;
    }>
  | Readonly<{
      id: "formatting";
      output: "legacy-check-result";
      inspect: LegacyCheckResultAdapter["inspect"];
      runLegacy: LegacyCheckResultAdapter["runLegacy"];
      planFixes?: CheckFixProvider;
    }>;

type AdapterSnapshotResult =
  | Readonly<{ valid: true; adapter: AdapterSnapshot }>
  | Readonly<{ valid: false; id: string }>;

function adapterId(value: unknown): string {
  if (!isCanonicalText(value)) {
    throw new TypeError("Adapter returned an invalid check id");
  }
  return displayLabel(value, "adapter check id");
}

export function snapshotAdapter(raw: CheckAdapter): AdapterSnapshotResult {
  const candidate = raw as unknown as Record<string, unknown>;
  let id = "unknown";
  try {
    id = adapterId(candidate.id);
    const output = candidate.output;
    const inspect = candidate.inspect;
    const planFixes = candidate.planFixes;
    if (typeof inspect !== "function") {
      throw new TypeError("Adapter returned an invalid inspect function");
    }
    if (planFixes !== undefined && typeof planFixes !== "function") {
      throw new TypeError("Adapter returned an invalid fix provider");
    }
    const inspectFunction = inspect as ObservationCheckAdapter["inspect"];
    if (output === "python" && typeof candidate.runPython === "function") {
      return Object.freeze({
        valid: true,
        adapter: Object.freeze({
          id,
          output,
          inspect: inspectFunction,
          runPython: candidate.runPython as PythonCheckAdapter["runPython"],
        }),
      });
    }
    if (output === "observations") {
      const collect = candidate.collect;
      if (typeof collect !== "function") {
        throw new TypeError("Adapter returned an invalid collect function");
      }
      return Object.freeze({
        valid: true,
        adapter: Object.freeze({
          id,
          output,
          inspect: inspectFunction,
          collect: collect as ObservationCheckAdapter["collect"],
          ...(planFixes === undefined
            ? {}
            : { planFixes: planFixes as CheckFixProvider }),
        }),
      });
    }
    if (output === "legacy-check-result" && id === "formatting") {
      const runLegacy = candidate.runLegacy;
      if (typeof runLegacy !== "function") {
        throw new TypeError("Adapter returned an invalid legacy function");
      }
      return Object.freeze({
        valid: true,
        adapter: Object.freeze({
          id,
          output,
          inspect: inspectFunction,
          runLegacy: runLegacy as LegacyCheckResultAdapter["runLegacy"],
          ...(planFixes === undefined
            ? {}
            : { planFixes: planFixes as CheckFixProvider }),
        }),
      });
    }
    throw new TypeError("Adapter returned an invalid output contract");
  } catch {
    return Object.freeze({ valid: false, id });
  }
}

export function snapshotApplicability(value: unknown): CheckApplicability {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Adapter returned invalid applicability");
  }
  const candidate = value as Record<string, unknown>;
  const applies = candidate.applies;
  const uncoveredPaths = candidate.uncoveredPaths;
  if (uncoveredPaths !== undefined && !Array.isArray(uncoveredPaths))
    throw new TypeError("Adapter returned invalid uncovered paths");
  const coverage =
    uncoveredPaths === undefined
      ? {}
      : {
          uncoveredPaths: Object.freeze(
            uncoveredPaths
              .map(normalizeRepositoryRelativePath)
              .sort(compareCodeUnits),
          ),
        };
  const unownedPaths = candidate.unownedPaths;
  if (unownedPaths !== undefined && !Array.isArray(unownedPaths))
    throw new TypeError("Adapter returned invalid unowned paths");
  const unowned =
    unownedPaths === undefined
      ? {}
      : {
          unownedPaths: Object.freeze(
            unownedPaths
              .map(normalizeRepositoryRelativePath)
              .sort(compareCodeUnits),
          ),
        };
  const independentTargets = candidate.independentTargets;
  if (independentTargets !== undefined && !Array.isArray(independentTargets))
    throw new TypeError("Adapter returned invalid independent targets");
  const independent =
    independentTargets === undefined
      ? {}
      : {
          independentTargets: Object.freeze(
            independentTargets.map(sanitizeCheckTarget),
          ),
        };
  const unchangedLintTargets = candidate.unchangedLintTargets;
  if (
    unchangedLintTargets !== undefined &&
    !Array.isArray(unchangedLintTargets)
  )
    throw new TypeError("Invalid unchanged lint targets");
  const unchangedLint =
    unchangedLintTargets === undefined
      ? {}
      : {
          unchangedLintTargets: Object.freeze(
            unchangedLintTargets.map(sanitizeCheckTarget),
          ),
        };
  if (applies === false) {
    const reason = candidate.reason;
    if (
      typeof reason !== "string" ||
      reason.length === 0 ||
      reason.trim() !== reason ||
      /[\u0000-\u001f\u007f]/u.test(reason)
    ) {
      throw new TypeError("Adapter returned an invalid skip reason");
    }
    return Object.freeze({
      applies,
      reason: displayProse(reason, "skip reason"),
      ...independent,
      ...unchangedLint,
      ...coverage,
      ...unowned,
    });
  }
  if (applies !== true) {
    throw new TypeError("Adapter returned invalid applicability");
  }
  const executionClass = candidate.executionClass;
  const requiresBaseline = candidate.requiresBaseline;
  const rawTargets = candidate.targets;
  const rawDisclosure = candidate.networkDisclosure;
  if (
    (executionClass !== "lightweight" &&
      executionClass !== "project-analysis" &&
      executionClass !== "network") ||
    typeof requiresBaseline !== "boolean" ||
    !Array.isArray(rawTargets)
  ) {
    throw new TypeError("Adapter returned invalid applicability");
  }
  const targets = Object.freeze(
    rawTargets
      .map((target) => sanitizeCheckTarget(target as CheckTarget))
      .sort((left, right) => compareCodeUnits(left.id, right.id)),
  );
  let networkDisclosure:
    | {
        readonly services: readonly string[];
        readonly metadata: readonly string[];
      }
    | undefined;
  if (rawDisclosure !== undefined) {
    if (
      executionClass !== "network" ||
      typeof rawDisclosure !== "object" ||
      rawDisclosure === null
    ) {
      throw new TypeError("Adapter returned invalid network disclosure");
    }
    const disclosure = rawDisclosure as Record<string, unknown>;
    if (
      !Array.isArray(disclosure.services) ||
      !Array.isArray(disclosure.metadata)
    ) {
      throw new TypeError("Adapter returned invalid network disclosure");
    }
    const services = Object.freeze(
      disclosure.services.map((service) =>
        displayProse(service, "network service"),
      ),
    );
    const metadata = Object.freeze(
      disclosure.metadata.map((field) =>
        displayProse(field, "network metadata"),
      ),
    );
    if (services.length === 0 || metadata.length === 0) {
      throw new TypeError("Adapter returned invalid network disclosure");
    }
    networkDisclosure = Object.freeze({ services, metadata });
  }
  return Object.freeze({
    applies,
    executionClass,
    requiresBaseline,
    targets,
    ...independent,
    ...unchangedLint,
    ...coverage,
    ...unowned,
    ...(networkDisclosure === undefined ? {} : { networkDisclosure }),
  });
}
