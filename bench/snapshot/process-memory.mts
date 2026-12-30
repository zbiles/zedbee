import { execa } from "execa";

export const MEMORY_INTERVAL_MS = 100;

type ProcessMemoryRow = readonly [
  pid: number | undefined,
  parent: number | undefined,
  kib: number | undefined,
];

async function readProcessTable(): Promise<ProcessMemoryRow[]> {
  if (process.platform === "win32")
    throw new Error("Windows process-tree sampler unavailable");
  const result = await execa("ps", ["-axo", "pid=,ppid=,rss="]);
  return result.stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [pid, parent, kib] = line.trim().split(/\s+/u).map(Number);
      return [pid, parent, kib];
    });
}

/** Add every descendant of an owned process to the owned set. */
function adoptDescendants(owned: Set<number>, rows: ProcessMemoryRow[]) {
  for (let changed = true; changed;) {
    changed = false;
    for (const [pid, parent] of rows)
      if (
        pid !== undefined &&
        parent !== undefined &&
        owned.has(parent) &&
        !owned.has(pid)
      ) {
        owned.add(pid);
        changed = true;
      }
  }
}

function residentBytes(owned: Set<number>, rows: ProcessMemoryRow[]): number {
  return rows.reduce(
    (sum, [pid, , kib]) =>
      sum + (pid !== undefined && owned.has(pid) ? (kib ?? 0) * 1024 : 0),
    0,
  );
}

/** External RSS sampler: retains discovered descendants across reparenting. */
export function sampleProcessTree() {
  const owned = new Set<number>();
  let stopped = false;
  let peakRssBytes = 0;
  let samples = 0;
  let failure: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | undefined;
  const pending = (async () => {
    while (!stopped) {
      try {
        const rows = await readProcessTable();
        adoptDescendants(owned, rows);
        const rss = residentBytes(owned, rows);
        if (rss > 0) {
          samples++;
          peakRssBytes = Math.max(peakRssBytes, rss);
        }
      } catch (error) {
        failure = error instanceof Error ? error.message : "RSS unavailable";
        break;
      }
      if (!stopped)
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, MEMORY_INTERVAL_MS);
        });
    }
  })();
  return {
    add: (pid: number) => {
      owned.add(pid);
    },
    async stop() {
      stopped = true;
      clearTimeout(timer);
      wake?.();
      await pending;
      return {
        peakRssBytes,
        samples,
        intervalMs: MEMORY_INTERVAL_MS,
        verified: failure === undefined && samples > 0,
        ...(failure === undefined ? {} : { failure }),
      };
    },
  };
}
