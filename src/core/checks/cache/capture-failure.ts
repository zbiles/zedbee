import { LIMITS } from "../../../shared/settings/limits.js";

export type DependencyCaptureFailure =
  | Readonly<{
      reason: "capacity";
      resource: keyof typeof LIMITS.dependencyInputs;
      observed: number;
      limit: number;
    }>
  | Readonly<{
      reason: "unsupported-scope" | "unreadable-input" | "inputs-changed";
    }>
  | Readonly<{ reason: "invalid-manifest"; lookup?: string }>;

/** Remembers why a capture can no longer produce a reusable manifest. */
export class CaptureFailures {
  private cause: DependencyCaptureFailure | undefined;

  /** Source-free, bounded first cause; never include paths or input contents. */
  get first(): DependencyCaptureFailure | undefined {
    return this.cause;
  }

  fail(failure: DependencyCaptureFailure): void {
    this.cause ??= Object.freeze(failure);
  }

  capacity(
    resource: keyof typeof LIMITS.dependencyInputs,
    observed: number,
  ): void {
    this.fail({
      reason: "capacity",
      resource,
      observed: Math.min(observed, Number.MAX_SAFE_INTEGER),
      limit: LIMITS.dependencyInputs[resource],
    });
  }
}
