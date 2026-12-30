import { LIMITS } from "../../settings/limits.js";
import {
  AnalyzerJobError,
  analyzerDiagnostic,
  sanitizeAnalyzerDiagnostic,
} from "../results/diagnostics.js";
import {
  ANALYZER_FAILURE_CATEGORIES,
  type AnalyzerDiagnostic,
  type AnalyzerFailureCategory,
} from "../../findings/analyzer-diagnostic.js";
import {
  CheckIncompleteError,
  type CheckIncompleteErrorOptions,
} from "../results/incomplete-error.js";
import {
  validateAnalyzerResult,
  type AnalyzerRequest,
  type AnalyzerResult,
} from "./protocol.js";
import { types } from "node:util";
import type { AnalyzerJobOptions } from "./run-job.js";

const arrayBufferBytes = Object.getOwnPropertyDescriptor(
  ArrayBuffer.prototype,
  "byteLength",
)!.get!;

const typedArrayBuffer = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  "buffer",
)!.get!;

const dataViewBuffer = Object.getOwnPropertyDescriptor(
  DataView.prototype,
  "buffer",
)!.get!;

export interface JobIdentity {
  readonly sessionId: string;
  readonly jobId: string;
}

export class AnalyzerCapacityError extends RangeError {
  readonly code = "ANALYZER_CAPACITY";
  constructor(readonly scope: "session" | "job" | "request") {
    super(`Analyzer ${scope} capacity exceeded.`);
    this.name = "AnalyzerCapacityError";
  }
}

/** Bound accepted local payloads before cloning. Service frame limits precede this. */
export function analyzerRequestRetentionBytes(value: unknown): number {
  let bytes = 0,
    fields = 0;
  const seen = new Set<object>();
  const pending: unknown[] = [value];
  while (pending.length) {
    const item = pending.pop();
    if (typeof item === "string") bytes += item.length * 2;
    else if (typeof item === "object" && item !== null && !seen.has(item)) {
      // Proxies can execute traps even during descriptor/prototype inspection.
      // No executable request state may run between accounting and cloning.
      if (types.isProxy(item))
        throw new TypeError("Invalid analyzer request object.");
      seen.add(item);
      bytes += 128;
      if (ArrayBuffer.isView(item))
        // Structured cloning a view copies its entire backing buffer. Intrinsic
        // getters avoid an overridden .buffer or .byteLength executing user code.
        bytes += arrayBufferBytes.call(
          (types.isDataView(item) ? dataViewBuffer : typedArrayBuffer).call(
            item,
          ),
        );
      else if (types.isArrayBuffer(item)) bytes += arrayBufferBytes.call(item);
      else {
        const prototype = Object.getPrototypeOf(item);
        if (
          prototype !== null &&
          prototype !==
            (Array.isArray(item) ? Array.prototype : Object.prototype)
        )
          throw new TypeError("Invalid analyzer request object.");
        for (const key in item)
          if (Object.hasOwn(item, key)) {
            bytes += 64 + key.length * 2;
            if (
              ++fields > LIMITS.analyzerJobs.requestFields ||
              bytes > LIMITS.analyzerJobs.requestBytes
            )
              throw new AnalyzerCapacityError("request");
            const descriptor = Object.getOwnPropertyDescriptor(item, key)!;
            if (!("value" in descriptor))
              throw new TypeError("Invalid analyzer request accessor.");
            pending.push(descriptor.value);
          }
      }
    } else bytes += 8;
    if (bytes > LIMITS.analyzerJobs.requestBytes)
      throw new AnalyzerCapacityError("request");
  }
  return bytes;
}

export function exactFields(
  value: unknown,
  fields: readonly string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => fields.includes(key))
  );
}

export function matchingIdentity(
  value: unknown,
  identity: JobIdentity,
  type: string,
  extra: readonly string[] = [],
): value is Record<string, unknown> {
  if (!exactFields(value, ["version", "type", "sessionId", "jobId", ...extra]))
    return false;
  return (
    value.version === 1 &&
    value.type === type &&
    value.sessionId === identity.sessionId &&
    value.jobId === identity.jobId
  );
}

export function jobFailure(
  request: AnalyzerRequest,
  category: AnalyzerFailureCategory,
  exitCode?: number | null,
  signal?: string | null,
): AnalyzerJobError {
  return new AnalyzerJobError(
    analyzerDiagnostic(
      request.checkId,
      request.operation,
      category,
      exitCode,
      signal,
    ),
  );
}

function incompleteDetails(
  request: AnalyzerRequest,
  value: unknown,
): CheckIncompleteErrorOptions | undefined {
  if (
    value !== undefined &&
    !exactFields(value, [
      "code",
      "message",
      "remediation",
      "path",
      "paths",
      "parseFailures",
      "snapshot",
      "projectPaths",
      "disposition",
      "diagnostic",
    ])
  )
    throw jobFailure(request, "invalid-response");
  return value as CheckIncompleteErrorOptions | undefined;
}

/** The worker's own diagnostic, which must describe this very request. */
function suppliedDiagnostic(
  request: AnalyzerRequest,
  category: unknown,
  incomplete: CheckIncompleteErrorOptions | undefined,
): AnalyzerDiagnostic | undefined {
  if (incomplete?.diagnostic === undefined) return undefined;
  const supplied = sanitizeAnalyzerDiagnostic(incomplete.diagnostic);
  if (
    supplied.checkId !== request.checkId ||
    supplied.operation !== request.operation ||
    supplied.category !== category
  )
    throw jobFailure(request, "invalid-response");
  return supplied;
}

function decodeFailure(
  request: AnalyzerRequest,
  value: Record<string, unknown>,
): Error {
  const category = value.category as AnalyzerFailureCategory;
  if ("result" in value || !ANALYZER_FAILURE_CATEGORIES.includes(category))
    throw jobFailure(request, "invalid-response");
  const incomplete = incompleteDetails(request, value.incomplete);
  const supplied = suppliedDiagnostic(request, category, incomplete);
  const snapshot =
    incomplete?.snapshot === undefined
      ? supplied?.snapshot
      : incomplete.snapshot === "last-commit"
        ? ("baseline" as const)
        : ("target" as const);
  const diagnostic = {
    ...analyzerDiagnostic(
      request.checkId,
      request.operation,
      category,
      value.exitCode as number | undefined,
      value.signal as string | undefined,
    ),
    ...(supplied?.failure === undefined ? {} : { failure: supplied.failure }),
    ...(snapshot === undefined ? {} : { snapshot }),
  };
  if (value.signal !== undefined && diagnostic.signal !== value.signal)
    throw jobFailure(request, "invalid-response");
  return incomplete === undefined
    ? new AnalyzerJobError(diagnostic)
    : new CheckIncompleteError({ ...incomplete, diagnostic });
}

/** Validate the entire provisional payload before accepting reset/ready. */
export function decodeWorkerResponse<R extends AnalyzerRequest>(
  request: R,
  value: unknown,
): { result: AnalyzerResult<R> } | { error: Error } {
  if (
    !exactFields(value, [
      "version",
      "ok",
      "result",
      "category",
      "exitCode",
      "signal",
      "incomplete",
    ]) ||
    value.version !== 1 ||
    typeof value.ok !== "boolean"
  )
    throw jobFailure(request, "invalid-response");
  if (!value.ok) return { error: decodeFailure(request, value) };
  if (!exactFields(value, ["version", "ok", "result"]))
    throw jobFailure(request, "invalid-response");
  return { result: validateAnalyzerResult(request, value.result) };
}

/** Timing values are bounded safe integers, in milliseconds. */
export function isJobTimingMs(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= LIMITS.telemetry.durationMs
  );
}

/** Report elapsed time to an observer; observer failures never affect a job. */
export function deliverJobTiming(
  options: AnalyzerJobOptions,
  kind: "queue" | "worker" | "result",
  durationMs: number,
): void {
  try {
    options.onTiming?.(kind, durationMs);
  } catch {}
}

export function reportJobTiming(
  options: AnalyzerJobOptions,
  kind: "queue" | "result",
  startedAt: number,
): void {
  deliverJobTiming(
    options,
    kind,
    Math.min(
      LIMITS.telemetry.durationMs,
      Math.max(0, Math.round(performance.now() - startedAt)),
    ),
  );
}
