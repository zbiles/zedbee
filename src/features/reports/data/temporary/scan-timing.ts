import { readRegularFile } from "../../../../shared/read-regular-file.js";
import { lstat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { LIMITS } from "../../../../shared/settings/limits.js";
import type { ScanTimingRequest } from "./common.js";
import { atomicReplace } from "./filesystem.js";

export const TIMING_FILE_NAME = ".scan-timing.json";

export async function isOrdinaryTimingFile(
  directory: string,
): Promise<boolean> {
  try {
    const value = JSON.parse(
      (await readRegularFile(join(directory, TIMING_FILE_NAME), 1024)).toString(
        "utf8",
      ),
    );
    return (
      value !== null &&
      value.schemaVersion === 1 &&
      /^[a-f0-9]{64}$/u.test(value.scope) &&
      Number.isSafeInteger(value.createdAtMs) &&
      value.createdAtMs >= 0 &&
      typeof value.durationMs === "number" &&
      Number.isFinite(value.durationMs) &&
      value.durationMs >= 0 &&
      value.durationMs <= LIMITS.reports.timingMs
    );
  } catch {
    return false;
  }
}

/** The last recorded duration for this scope; an expired record is removed. */
export async function readScanTiming(
  directory: string,
  nowMs: number,
  request: ScanTimingRequest,
): Promise<number | undefined> {
  const path = join(directory, TIMING_FILE_NAME);
  const value = JSON.parse(
    (await readRegularFile(path, 1024)).toString("utf8"),
  ) as Record<string, unknown>;
  if (
    value.schemaVersion !== 1 ||
    typeof value.createdAtMs !== "number" ||
    !Number.isSafeInteger(value.createdAtMs) ||
    value.createdAtMs > nowMs ||
    typeof value.durationMs !== "number" ||
    !Number.isFinite(value.durationMs) ||
    value.durationMs < 0 ||
    value.durationMs > LIMITS.reports.timingMs
  )
    return undefined;
  if (nowMs - value.createdAtMs >= request.maxAgeMs) {
    const metadata = await lstat(path);
    if (metadata.isFile() && !metadata.isSymbolicLink()) await unlink(path);
    return undefined;
  }
  return value.scope === request.scope ? value.durationMs : undefined;
}

export function isRecordableTiming(
  request: ScanTimingRequest & { readonly durationMs: number },
): boolean {
  return (
    request.maxAgeMs !== 0 &&
    Number.isFinite(request.durationMs) &&
    request.durationMs >= 0 &&
    request.durationMs <= LIMITS.reports.timingMs
  );
}

export async function writeScanTiming(
  directory: string,
  nowMs: number,
  request: ScanTimingRequest & { readonly durationMs: number },
): Promise<void> {
  await atomicReplace(
    directory,
    join(directory, TIMING_FILE_NAME),
    JSON.stringify({
      schemaVersion: 1,
      scope: request.scope,
      createdAtMs: nowMs,
      durationMs: request.durationMs,
    }),
    [],
  );
}
