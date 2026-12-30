import type {
  CiProvider,
  Environment,
} from "../../../shared/settings/environment.js";

export interface TelemetryContext {
  readonly environment: "ci" | "ci_not_detected";
  readonly ci_provider?: NonNullable<CiProvider>;
}

/** Describes the host in the fixed terms of the telemetry contract. */
export function telemetryContext({
  ciProvider,
}: Environment): TelemetryContext {
  return ciProvider === undefined
    ? { environment: "ci_not_detected" }
    : { environment: "ci", ci_provider: ciProvider };
}
