import { basename } from "node:path";
import { execa } from "execa";

const ROLES = ["node", "git", "npm", "yarn", "pnpm", "bun"] as const;
const MAX_PROCESSES = 4096;
const SAMPLE_INTERVAL_MS = 1000;

export interface ProcessRow {
  pid: number;
  parent: number;
  role: (typeof ROLES)[number] | "other";
}

function parseProcessLine(line: string): ProcessRow[] {
  const match = /^\s*(\d+)\s+(\d+)\s+(.+)$/u.exec(line);
  if (!match) return [];
  const name = basename(match[3]!).replace(/[()]/gu, "");
  const role = ROLES.find((candidate) => candidate === name) ?? "other";
  return [{ pid: Number(match[1]), parent: Number(match[2]), role }];
}

async function ownedProcesses(roots: readonly number[]): Promise<ProcessRow[]> {
  if (process.platform === "win32") return [];
  // Read executable identity only, never command arguments or environment.
  const result = await execa("ps", ["-axo", "pid=,ppid=,comm="], {
    reject: false,
    timeout: 2000,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (result.exitCode !== 0)
    throw Error("Owned process sampling is unavailable.");
  const all = result.stdout.split("\n").flatMap(parseProcessLine);
  const selected = new Set(roots),
    rows: ProcessRow[] = [];
  for (let round = 0; round < 64; round++) {
    let added = false;
    for (const row of all)
      if (!selected.has(row.pid) && selected.has(row.parent)) {
        selected.add(row.pid);
        rows.push(row);
        added = true;
      }
    if (!added) break;
  }
  return rows.slice(0, MAX_PROCESSES);
}

/** Watch the descendants of a benchmarked command while it runs. */
export function observeProcesses({
  enabled,
  complete,
  roots,
}: {
  enabled: boolean;
  /** False when some processes are already known to be out of sight. */
  complete: boolean;
  roots: readonly number[];
}) {
  const processes = new Map<string, ProcessRow>();
  let pending: Promise<void> | undefined;
  let partial = process.platform === "win32" || !enabled || !complete;
  const observe = () => {
    if (pending) return;
    pending = ownedProcesses(roots)
      .then((rows) => {
        for (const row of rows) {
          if (processes.size >= MAX_PROCESSES) {
            partial = true;
            break;
          }
          processes.set(`${row.pid}:${row.parent}:${row.role}`, row);
        }
      })
      .catch(() => {
        partial = true;
      })
      .finally(() => {
        pending = undefined;
      });
  };
  const timer = enabled ? setInterval(observe, SAMPLE_INTERVAL_MS) : undefined;
  if (enabled) observe();
  return {
    async stop() {
      if (timer) clearInterval(timer);
      await pending;
      return {
        processes: [...processes.values()],
        processSamplingPartial: partial,
      };
    },
  };
}
