import { describe, expect, it } from "vitest";
import {
  idleSlotFor,
  waitsForSharedResults,
} from "../../../../src/features/check-workers/data/slot-assignment.js";

type Slot = Parameters<typeof idleSlotFor>[0][number];
type Job = Parameters<typeof idleSlotFor>[1];

const MINE = "my session";
const OTHER = "another session";

function slot(name: string, session?: string, lastCheck = "secrets"): Slot {
  return { name, entry: "worker.js", session, lastCheck } as unknown as Slot;
}

/** The worker a complexity check from my session would get. */
function chosen(...idle: readonly Slot[]) {
  const job = {
    session: MINE,
    request: { checkId: "cyclomaticComplexity" },
  } as unknown as Job;
  return (
    idleSlotFor(idle, job, "worker.js") as unknown as
      { name: string } | undefined
  )?.name;
}

describe("idleSlotFor", () => {
  it("prefers my session's worker that already loaded the same engine", () => {
    expect(
      chosen(
        slot("free", undefined, "lint"),
        slot("mine", MINE),
        slot("mine, same engine", MINE, "lint"),
      ),
    ).toBe("mine, same engine");
  });

  it("prefers the worker that has the other complexity check's results", () => {
    expect(
      chosen(
        slot("mine, same engine", MINE, "lint"),
        slot("mine, same results", MINE, "readabilityComplexity"),
      ),
    ).toBe("mine, same results");
  });

  it("prefers any worker of my session over a free one", () => {
    expect(chosen(slot("free", undefined, "lint"), slot("mine", MINE))).toBe(
      "mine",
    );
  });

  it("prefers a free worker that already loaded the same engine", () => {
    expect(
      chosen(slot("free"), slot("free, same engine", undefined, "lint")),
    ).toBe("free, same engine");
    expect(chosen(slot("free"))).toBe("free");
  });

  it("never takes another session's worker", () => {
    expect(chosen(slot("theirs", OTHER, "lint"))).toBeUndefined();
  });
});

describe("waitsForSharedResults", () => {
  function waits(checkId: string, running: string, session = MINE): boolean {
    const busy = { session, job: { request: { checkId: running } } };
    const job = { session: MINE, request: { checkId } };
    return waitsForSharedResults(
      job as unknown as Job,
      [busy, { session: MINE }] as unknown as Slot[],
    );
  }

  it("waits only for the other complexity check of the same session", () => {
    expect(waits("readabilityComplexity", "cyclomaticComplexity")).toBe(true);
    expect(waits("cyclomaticComplexity", "readabilityComplexity")).toBe(true);
    expect(waits("readabilityComplexity", "cyclomaticComplexity", OTHER)).toBe(
      false,
    );
    // Another workspace's files: there is nothing to share.
    expect(waits("cyclomaticComplexity", "cyclomaticComplexity")).toBe(false);
    expect(waits("lint", "cyclomaticComplexity")).toBe(false);
  });
});
