import { diffLines } from "diff";
import { LIMITS } from "./settings/limits.js";

/** A run of old lines and the new lines now in their place. */
export interface LineRun {
  readonly baselineStart: number;
  readonly targetStart: number;
  readonly baselineCount: number;
  readonly targetCount: number;
  readonly unchanged: boolean;
}

interface LineChange {
  readonly count: number;
  readonly added: boolean;
  readonly removed: boolean;
}

function sharedStart(before: readonly string[], after: readonly string[]) {
  const end = Math.min(before.length, after.length);
  let count = 0;
  while (count < end && before[count] === after[count]) count += 1;
  return count;
}

/** The lines both texts start and end with, and everything between as edited. */
function roughChanges(before: string, after: string): readonly LineChange[] {
  const old = before.split("\n");
  const current = after.split("\n");
  const start = sharedStart(old, current);
  const end = sharedStart(
    old.slice(start).reverse(),
    current.slice(start).reverse(),
  );
  return [
    { count: start, added: false, removed: false },
    { count: old.length - start - end, added: false, removed: true },
    { count: current.length - start - end, added: true, removed: false },
    { count: end, added: false, removed: false },
  ].filter(({ count }) => count > 0);
}

/**
 * Lines up two versions of a file. Comparing versions with thousands of edits
 * can take minutes, so those are lined up roughly instead.
 */
export function lineRuns(
  before: string,
  after: string,
  timeout: number = LIMITS.results.lineDiffMs,
): readonly LineRun[] {
  const changes: readonly LineChange[] =
    diffLines(before, after, { timeout }) ?? roughChanges(before, after);
  const runs: {
    -readonly [Key in keyof LineRun]: LineRun[Key];
  }[] = [];
  let baselineStart = 1;
  let targetStart = 1;
  for (const { count, added, removed } of changes) {
    const unchanged = !added && !removed;
    let run = runs.at(-1);
    if (run === undefined || unchanged || run.unchanged) {
      run = {
        baselineStart,
        targetStart,
        baselineCount: 0,
        targetCount: 0,
        unchanged,
      };
      runs.push(run);
    }
    if (!added) {
      run.baselineCount += count;
      baselineStart += count;
    }
    if (!removed) {
      run.targetCount += count;
      targetStart += count;
    }
  }
  return runs;
}
