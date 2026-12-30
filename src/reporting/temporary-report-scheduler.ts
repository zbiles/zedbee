import { LIMITS } from "../settings/limits.js";
import { randomInt, randomUUID } from "node:crypto";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  atomicReplace,
  ensureManagedDirectory,
  readBoundedRegularFile,
} from "./temporary-report-filesystem.js";
import {
  acquireLock,
  releaseLock,
  type OwnedLock,
} from "./temporary-report-lock.js";
import {
  isTrackedReportName,
  loadState,
  removeExpiredReports,
  serializeState,
  STATE_FILE_NAME,
} from "./temporary-report-lifecycle.js";
import {
  errorCode,
  warning,
  type ReportMaintenanceWarning,
} from "./temporary-report-common.js";

interface Entry {
  directory: string;
  fileName: string;
  createdAtMs: number;
  expiresAtMs: number;
  dev: string;
  ino: string;
}

// Registration claims a slot independently of the scheduler lock. No directory
// enumeration is needed: later runs walk a small, fixed set of slot names.
export async function scheduleReportMaintenance(
  root: string,
  currentDirectory: string,
  nowMs: number,
  maxAgeMs: number,
  reportPath: string | undefined,
  platform: NodeJS.Platform,
  warnings: ReportMaintenanceWarning[],
): Promise<void> {
  let schedulerLock: OwnedLock | undefined;
  try {
    const scheduler = await ensureManagedDirectory(
      root,
      ".report-scheduler-v1",
      platform,
    );
    if (
      reportPath !== undefined &&
      nowMs <= Number.MAX_SAFE_INTEGER - maxAgeMs
    ) {
      const file = await lstat(reportPath, { bigint: true });
      if (file.isFile() && !file.isSymbolicLink()) {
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
    }
    schedulerLock = await acquireLock(scheduler, warnings, 0);
    const cursorPath = join(scheduler, "cursor.json");
    const cursor = await readCursor(cursorPath);
    if (cursor === undefined) return;
    for (let i = 0; i < LIMITS.reports.cleanupBatch; i++) {
      await visitSlot(
        slotPath(scheduler, (cursor + i) % LIMITS.reports.scheduleSlots),
        root,
        currentDirectory,
        nowMs,
        platform,
      );
    }
    await atomicReplace(
      scheduler,
      cursorPath,
      JSON.stringify(
        (cursor + LIMITS.reports.cleanupBatch) % LIMITS.reports.scheduleSlots,
      ),
      warnings,
    );
  } catch {
    // Opportunistic maintenance must not change the scan result.
  } finally {
    if (schedulerLock)
      await releaseLock(schedulerLock, warnings).catch(() => {});
  }
}

async function readCursor(path: string): Promise<number | undefined> {
  try {
    const value: unknown = JSON.parse(await readBoundedRegularFile(path, 32));
    return typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0 &&
      value < LIMITS.reports.scheduleSlots
      ? value
      : undefined;
  } catch (error) {
    return errorCode(error) === "ENOENT" ? 0 : undefined;
  }
}

async function visitSlot(
  path: string,
  root: string,
  currentDirectory: string,
  nowMs: number,
  platform: NodeJS.Platform,
): Promise<void> {
  try {
    const entry: unknown = JSON.parse(
      await readBoundedRegularFile(path, LIMITS.reports.registrationBytes),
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
    return errorCode(error) === "ENOENT";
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

async function cleanEntry(
  root: string,
  entry: Entry,
  nowMs: number,
  platform: NodeJS.Platform,
): Promise<boolean> {
  let lock: OwnedLock | undefined;
  const warnings: ReportMaintenanceWarning[] = [];
  try {
    const candidate = join(root, entry.directory);
    let dir;
    try {
      dir = await lstat(candidate);
    } catch (error) {
      if (errorCode(error) === "ENOENT") return true;
      throw error;
    }
    if (
      !dir.isDirectory() ||
      dir.isSymbolicLink() ||
      dirname(await realpath(candidate)) !== root
    )
      return false;
    const directory = await ensureManagedDirectory(
      root,
      entry.directory,
      platform,
    );
    lock = await acquireLock(directory, warnings, 0);
    const state = await loadState(directory, warnings, nowMs);
    if (warnings.length) return false;
    const tracked = state.reports.find(
      (r) =>
        r.fileName === entry.fileName && r.createdAtMs === entry.createdAtMs,
    );
    if (!tracked) return true;
    const filePath = join(directory, entry.fileName);
    let file;
    try {
      file = await lstat(filePath, { bigint: true });
    } catch (error) {
      if (errorCode(error) !== "ENOENT") throw error;
    }
    if (file !== undefined) {
      if (!file.isFile() || file.isSymbolicLink()) return false;
      if (!matchesIdentity(file, entry)) return true;
      const reports = await removeExpiredReports(
        directory,
        [tracked],
        nowMs,
        entry.expiresAtMs - entry.createdAtMs,
        warnings,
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
