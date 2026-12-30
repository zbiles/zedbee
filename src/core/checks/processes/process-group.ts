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

async function signalStoppingGroup(
  pid: number,
  signal: NodeJS.Signals,
): Promise<void> {
  try {
    signalProcessGroup(pid, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    // Darwin can report EPERM for an existing group containing only zombies.
    // Such a group still needs ESRCH proof after its parent reaps it. A live
    // member or unavailable inventory instead preserves the permission failure.
    try {
      const stdout = await readProcessInventory("pid=,pgid=,stat=");
      for (const line of stdout.trim().split("\n").filter(Boolean)) {
        const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*$/u.exec(line);
        if (!row || (Number(row[2]) === pid && !row[3]!.startsWith("Z")))
          throw error;
      }
    } catch {
      throw error;
    }
  }
}

/** The parent retains this group identity before any engine can start. */
export async function stopProcessGroup(pid: number): Promise<void> {
  if (!processGroupAlive(pid)) return;
  await signalStoppingGroup(pid, "SIGTERM");
  const forceAt = performance.now() + LIMITS.processes.terminationGraceMs;
  let forced = false;
  while (processGroupAlive(pid)) {
    if (!forced && performance.now() >= forceAt) {
      await signalStoppingGroup(pid, "SIGKILL");
      forced = true;
    }
    await new Promise<void>((resolve) =>
      setTimeout(resolve, LIMITS.processes.pollMs),
    );
  }
}
