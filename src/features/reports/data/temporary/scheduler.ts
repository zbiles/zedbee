import { isFileNotFound } from "../../../../shared/path-errors.js";
import { ifPresent, lstatIfPresent } from "../../../../shared/path-errors.js";
import { readRegularFile } from "../../../../shared/read-regular-file.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { randomInt, randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { atomicReplace, ensureManagedDirectory } from "./filesystem.js";
import { acquireLock, releaseLock, type OwnedLock } from "./lock.js";
import { isTrackedReportName } from "./report-files.js";
import {
  loadState,
  serializeState,
  STATE_FILE_NAME,
} from "./lifecycle-state.js";
import { removeExpiredReports } from "./expired-reports.js";
import { errorCode, warning, type ReportMaintenanceWarning } from "./common.js";

interface Entry {
  directory: string;
  fileName: string;
  createdAtMs: number;
  expiresAtMs: number;
  dev: string;
  ino: string;
}

interface ScheduleRequest {
  /** The user's managed directory, holding one directory per repository. */
  readonly root: string;
  readonly currentDirectory: string;
  readonly nowMs: number;
  readonly maxAgeMs: number;
  readonly reportPath: string | undefined;
  readonly platform: NodeJS.Platform;
  readonly warnings: ReportMaintenanceWarning[];
}

/** Lets other checkouts expire this report if this one never runs again. */
async function registerReport(
  scheduler: string,
  { currentDirectory, nowMs, maxAgeMs, reportPath, warnings }: ScheduleRequest,
): Promise<void> {
  if (reportPath === undefined || nowMs > Number.MAX_SAFE_INTEGER - maxAgeMs)
    return;
  const file = await lstat(reportPath, { bigint: true });
  if (!file.isFile() || file.isSymbolicLink()) return;
  const registered = await register(scheduler, {
    directory: basename(currentDirectory),
    fileName: basename(reportPath),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + maxAgeMs,
    dev: file.dev.toString(),
    ino: file.ino.toString(),
  });
  if (!registered)
    warnings.push(
      warning(
        "TEMP_REPORT_CLEANUP_FAILED",
        "Cross-checkout cleanup registration is full; this report remains eligible for cleanup in its own checkout.",
      ),
    );
}

/** Visits the next few slots and remembers where the following run resumes. */
async function visitNextSlots(
  scheduler: string,
  request: ScheduleRequest,
): Promise<void> {
  const cursorPath = join(scheduler, "cursor.json");
  const cursor = await readCursor(cursorPath);
  if (cursor === undefined) return;
  for (let i = 0; i < LIMITS.reports.cleanupBatch; i++) {
    await visitSlot(
      slotPath(scheduler, (cursor + i) % LIMITS.reports.scheduleSlots),
      request,
    );
  }
  await atomicReplace(
    scheduler,
    cursorPath,
    JSON.stringify(
      (cursor + LIMITS.reports.cleanupBatch) % LIMITS.reports.scheduleSlots,
    ),
    request.warnings,
  );
}

// Registration claims a slot independently of the scheduler lock. No directory
// enumeration is needed: later runs walk a small, fixed set of slot names.
export async function scheduleReportMaintenance(
  request: ScheduleRequest,
): Promise<void> {
  const { root, platform, warnings } = request;
  let schedulerLock: OwnedLock | undefined;
  try {
    const scheduler = await ensureManagedDirectory(
      root,
      ".report-scheduler-v1",
      platform,
    );
    await registerReport(scheduler, request);
    schedulerLock = await acquireLock(scheduler, warnings, 0);
    await visitNextSlots(scheduler, request);
  } catch {
    // Opportunistic maintenance must not change the scan result.
  } finally {
    if (schedulerLock)
      await releaseLock(schedulerLock, warnings).catch(() => {});
  }
}

async function readCursor(path: string): Promise<number | undefined> {
  try {
    const value: unknown = JSON.parse(
      (await readRegularFile(path, 32)).toString("utf8"),
    );
    return typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value < LIMITS.reports.scheduleSlots
      ? value
      : undefined;
  } catch (error) {
    return isFileNotFound(error) ? 0 : undefined;
  }
}

async function visitSlot(
  path: string,
  { root, currentDirectory, nowMs, platform }: ScheduleRequest,
): Promise<void> {
  try {
    const entry: unknown = JSON.parse(
      (await readRegularFile(path, LIMITS.reports.registrationBytes)).toString(
        "utf8",
      ),
    );
    if (!validEntry(entry)) return;
    if (entry.directory === basename(currentDirectory)) {
      if (await isStaleLocalEntry(currentDirectory, entry)) await unlink(path);
      return;
    }
    if (
      entry.expiresAtMs <= nowMs &&
      (await cleanEntry(root, entry, nowMs, platform))
    )
      await unlink(path);
  } catch {
    // Empty, malformed or unsafe slots remain untouched.
  }
}

async function isStaleLocalEntry(
  directory: string,
  entry: Entry,
): Promise<boolean> {
  try {
    const file = await lstat(join(directory, entry.fileName), { bigint: true });
    return (
      file.isFile() && !file.isSymbolicLink() && !matchesIdentity(file, entry)
    );
  } catch (error) {
    return isFileNotFound(error);
  }
}

function matchesIdentity(
  file: { dev: bigint; ino: bigint },
  entry: Entry,
): boolean {
  return file.dev.toString() === entry.dev && file.ino.toString() === entry.ino;
}

function slotPath(scheduler: string, slot: number): string {
  return join(scheduler, `slot-${slot}.json`);
}

async function register(scheduler: string, entry: Entry): Promise<boolean> {
  const temporary = join(scheduler, `.registration-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(entry));
    await handle.sync();
    await handle.close();
    const start = randomInt(LIMITS.reports.scheduleSlots);
    for (let i = 0; i < LIMITS.reports.registrationProbes; i++) {
      try {
        await link(
          temporary,
          slotPath(scheduler, (start + i) % LIMITS.reports.scheduleSlots),
        );
        return true;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
    return false;
  } finally {
    await handle.close().catch(() => {});
    await unlink(temporary).catch(() => {});
  }
}

function validEntry(value: unknown): value is Entry {
  if (!value || typeof value !== "object") return false;
  const e = value as Entry;
  return (
    Object.keys(e).sort().join(",") ===
      "createdAtMs,dev,directory,expiresAtMs,fileName,ino" &&
    typeof e.directory === "string" &&
    /^[a-f0-9]{32}$/u.test(e.directory) &&
    isTrackedReportName(e.fileName) &&
    typeof e.dev === "string" &&
    /^(0|[1-9][0-9]*)$/u.test(e.dev) &&
    typeof e.ino === "string" &&
    /^(0|[1-9][0-9]*)$/u.test(e.ino) &&
    [e.createdAtMs, e.expiresAtMs].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    e.expiresAtMs >= e.createdAtMs
  );
}

async function reportFolderState(
  root: string,
  name: string,
): Promise<"missing" | "unsafe" | "managed"> {
  const path = join(root, name);
  const folder = await lstatIfPresent(path);
  if (folder === undefined) return "missing";
  return folder.isDirectory() &&
    !folder.isSymbolicLink() &&
    dirname(await realpath(path)) === root
    ? "managed"
    : "unsafe";
}

/** Another file may since have taken the report's name; that one is not ours. */
async function reportFileState(
  path: string,
  entry: Entry,
): Promise<"missing" | "unsafe" | "replaced" | "present"> {
  const file = await ifPresent(lstat(path, { bigint: true }));
  if (file === undefined) return "missing";
  if (!file.isFile() || file.isSymbolicLink()) return "unsafe";
  return matchesIdentity(file, entry) ? "present" : "replaced";
}

async function cleanEntry(
  root: string,
  entry: Entry,
  nowMs: number,
  platform: NodeJS.Platform,
): Promise<boolean> {
  let lock: OwnedLock | undefined;
  const warnings: ReportMaintenanceWarning[] = [];
  try {
    const folder = await reportFolderState(root, entry.directory);
    if (folder !== "managed") return folder === "missing";
    const directory = await ensureManagedDirectory(
      root,
      entry.directory,
      platform,
    );
    lock = await acquireLock(directory, warnings, 0);
    const run = { repositoryDirectory: directory, nowMs, warnings };
    const state = await loadState(run);
    if (warnings.length) return false;
    const tracked = state.reports.find(
      (r) =>
        r.fileName === entry.fileName && r.createdAtMs === entry.createdAtMs,
    );
    if (!tracked) return true;
    const file = await reportFileState(join(directory, entry.fileName), entry);
    if (file === "unsafe") return false;
    if (file === "replaced") return true;
    if (file === "present") {
      const reports = await removeExpiredReports(
        run,
        [tracked],
        entry.expiresAtMs - entry.createdAtMs,
      );
      if (warnings.length || reports.length) return false;
    }
    await atomicReplace(
      directory,
      join(directory, STATE_FILE_NAME),
      serializeState({
        schemaVersion: 2,
        reports: state.reports.filter((r) => r !== tracked),
      }),
      warnings,
    );
    return true;
  } catch {
    return false;
  } finally {
    if (lock) await releaseLock(lock, warnings).catch(() => {});
  }
}
