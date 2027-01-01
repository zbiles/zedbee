import { describe, expect, it } from "vitest";
import { compareObservationSets } from "../../../../src/core/findings/attribution/compare.js";
import { comparedMessage } from "../../../../src/core/findings/attribution/compared-message.js";
import { pairLocationObservations } from "../../../../src/core/findings/attribution/pair-locations.js";
import type { Observation } from "../../../../src/core/findings/types.js";
import { changeSetOf } from "../../../helpers/change-set.js";

const FILE = "src/value.ts";
const SHADOW = "'x' is already declared in the upper scope on line";
const LONG = (lines: number) =>
  `Function 'f' has too many lines (${lines}). Maximum allowed is 8.`;

describe("comparedMessage", () => {
  it("leaves out the other line that a message names", () => {
    expect(comparedMessage(`${SHADOW} 1 column 7.`)).toEqual(
      comparedMessage(`${SHADOW} 12 column 3.`),
    );
  });

  it.each([
    [LONG(12), 12],
    ["Function 'f' has a complexity of 9. Maximum allowed is 5.", 9],
    ["Blocks are nested too deeply (5). Maximum allowed is 4.", 5],
  ])("keeps apart what was counted in %s", (message, amount) => {
    const other = message.replace(String(amount), "77");
    expect(comparedMessage(message)).toEqual({
      ...comparedMessage(other),
      amount,
    });
  });

  it.each([
    ["No magic number: 5.", "No magic number: 7."],
    ["'x1' is never used.", "'x2' is never used."],
    [LONG(12), LONG(12).replace("is 8", "is 9")],
  ])("still tells apart %s and %s", (before, after) => {
    expect(comparedMessage(before).comparisonIdentity).not.toBe(
      comparedMessage(after).comparisonIdentity,
    );
  });
});

describe("an old problem that a rule counts", () => {
  const report = (...messages: readonly string[]): Observation[] =>
    messages.map((message) => ({
      check: "lint",
      rule: "max-lines-per-function",
      identity: "max-lines-per-function",
      severity: "error",
      message: "A function has too many lines.",
      ...comparedMessage(message),
      location: { file: FILE, startLine: 1, startColumn: 1, endLine: 1 },
    }));
  const blamed = (before: readonly string[], after: readonly string[]) => {
    const files = { [FILE]: "function f() {}" };
    const paired = pairLocationObservations(
      { files, observations: report(...before) },
      { files, observations: report(...after) },
      changeSetOf([
        {
          path: FILE,
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    return compareObservationSets(
      paired.baselineObservations,
      paired.targetObservations,
      {
        changedPaths: [FILE],
        changedEntityIdentities: [],
        repositoryDelta: false,
        fileDelta: true,
        addedRanges: [{ file: FILE, start: 1, end: 1 }],
      },
    ).filter(({ attribution }) => attribution.staged).length;
  };

  it("stays old while it does not grow", () => {
    expect(blamed([LONG(12)], [LONG(12)])).toBe(0);
    expect(blamed([LONG(12)], [LONG(11)])).toBe(0);
  });
  it("is new once it grows", () => {
    expect(blamed([LONG(12)], [LONG(13)])).toBe(1);
  });
  it("covers one problem only", () => {
    expect(blamed([LONG(12)], [LONG(11), LONG(10)])).toBe(1);
    expect(blamed([], [LONG(12)])).toBe(1);
  });
});
