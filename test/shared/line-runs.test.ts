import { describe, expect, it } from "vitest";
import { lineRuns } from "../../src/shared/line-runs.js";

const text = (lines: string) => lines.split("").join("\n");
const OUT_OF_TIME = -1;

/** Each run as "old lines>new lines", with "=" for unchanged ones. */
function runs(before: string, after: string, timeout?: number) {
  return lineRuns(text(before), text(after), timeout).map(
    ({ unchanged, ...run }) =>
      `${run.baselineStart}+${run.baselineCount}${unchanged ? "=" : ">"}${run.targetStart}+${run.targetCount}`,
  );
}

describe("lineRuns", () => {
  it("lines up the lines around each edit", () => {
    expect(runs("abcde", "aXcYZe")).toEqual([
      "1+1=1+1",
      "2+1>2+1",
      "3+1=3+1",
      "4+1>4+2",
      "5+1=6+1",
    ]);
  });

  it("lines up only the start and end when there is no time for more", () => {
    expect(runs("abcde", "aXcYZe", OUT_OF_TIME)).toEqual([
      "1+1=1+1",
      "2+3>2+4",
      "5+1=6+1",
    ]);
    expect(runs("ab", "aab", OUT_OF_TIME)).toEqual([
      "1+1=1+1",
      "2+0>2+1",
      "2+1=3+1",
    ]);
    expect(runs("ab", "ab", OUT_OF_TIME)).toEqual(["1+2=1+2"]);
    expect(runs("ab", "xyz", OUT_OF_TIME)).toEqual(["1+2>1+3"]);
  });
});
