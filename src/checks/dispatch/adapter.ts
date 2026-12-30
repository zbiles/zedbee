import { displayLabel } from "../../shared/display-text.js";
import type {
  CheckAdapter,
  ObservationCheckAdapter,
  LegacyCheckResultAdapter,
  PythonCheckAdapter,
  CheckFixProvider,
} from "../contract/adapter.js";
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
