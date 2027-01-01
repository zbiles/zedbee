import { describe, expect, it } from "vitest";
import { idleSlotFor } from "../../../../src/features/check-workers/data/slot-assignment.js";

type Slot = Parameters<typeof idleSlotFor>[0][number];
type Job = Parameters<typeof idleSlotFor>[1];

const MINE = "my session";
const OTHER = "another session";

function slot(name: string, session?: string, affinity = "secrets"): Slot {
  return { name, entry: "worker.js", session, affinity } as unknown as Slot;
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
        slot("free", undefined, "syntax"),
        slot("mine", MINE),
        slot("mine, same engine", MINE, "syntax"),
      ),
    ).toBe("mine, same engine");
  });

  it("prefers any worker of my session over a free one", () => {
    expect(chosen(slot("free", undefined, "syntax"), slot("mine", MINE))).toBe(
      "mine",
    );
  });

  it("prefers a free worker that already loaded the same engine", () => {
    expect(
      chosen(slot("free"), slot("free, same engine", undefined, "syntax")),
    ).toBe("free, same engine");
    expect(chosen(slot("free"))).toBe("free");
  });

  it("never takes another session's worker", () => {
    expect(chosen(slot("theirs", OTHER, "syntax"))).toBeUndefined();
  });
});
