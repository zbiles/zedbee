import { LIMITS } from "../../../shared/settings/limits.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Fixed, bounded OS process inventory with the requested `ps -o` columns. */
async function readProcessInventory(columns: string): Promise<string> {
  const { stdout } = await promisify(execFile)("/bin/ps", ["-axo", columns], {
    encoding: "utf8",
    maxBuffer: LIMITS.processes.listingBytes,
    timeout: LIMITS.processes.terminationGraceMs,
    killSignal: "SIGKILL",
  });
  return stdout;
}

/** POSIX has no group-member count syscall; use the fixed OS process inventory. */
export async function processGroupHasDescendants(
  pid: number,
): Promise<boolean> {
  const stdout = await readProcessInventory("pid=,pgid=");
  return stdout
    .trim()
    .split("\n")
    .some((line) => {
      if (!/^\s*\d+\s+\d+\s*$/u.test(line))
        throw new Error("Invalid process inventory");
      const [member, group] = line.trim().split(/\s+/u).map(Number);
      return group === pid && member !== pid;
    });
}

export function processGroupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export function signalProcessGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

/** What `ps` shows for a process that has ended (Z, X) or is ending (E, macOS). */
const ENDING_STATE = /^[ZX]|E/u;

async function hasLiveMember(group: number): Promise<boolean> {
  const stdout = await readProcessInventory("pid=,pgid=,stat=");
  return stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .some((line) => {
      const row = /^\s*\d+\s+(\d+)\s+(\S+)\s*$/u.exec(line);
      if (!row) throw new Error("Invalid process inventory");
      return Number(row[1]) === group && !ENDING_STATE.test(row[2]!);
    });
}

/**
 * Asks a group to end. macOS refuses to signal one whose members have all ended
 * or are ending, so a refusal says nothing yet: the caller keeps waiting.
 */
export function requestGroupEnd(pid: number): void {
  try {
    signalProcessGroup(pid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
  }
}

/** Kills a group that outlived its grace, or throws when it may not be killed. */
async function forceGroupEnd(pid: number): Promise<void> {
  try {
    signalProcessGroup(pid, "SIGKILL");
  } catch (error) {
    if (await hasLiveMember(pid).catch(() => true)) throw error;
  }
}

/** The parent retains this group identity before any engine can start. */
export async function stopProcessGroup(pid: number): Promise<void> {
  if (!processGroupAlive(pid)) return;
  requestGroupEnd(pid);
  const forceAt = performance.now() + LIMITS.processes.terminationGraceMs;
  let forced = false;
  while (processGroupAlive(pid)) {
    if (!forced && performance.now() >= forceAt) {
      await forceGroupEnd(pid);
      forced = true;
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, LIMITS.processes.pollMs),
    );
  }
}
