import { describe, expect, it } from "vitest";
import { pairLocationObservations } from "../../../../src/core/findings/attribution/pair-locations.js";
import type { Observation } from "../../../../src/core/findings/types.js";
import { changeSetOf } from "../../../helpers/change-set.js";

const FILE = "src/value.ts";

/** Problems named by their lines, such as `3` or `3-5`. */
function side(lines: string, problems: readonly string[], message = "Wrong.") {
  return {
    files: { [FILE]: `${lines.split("").join("\n")}\n` },
    observations: problems.map((problem): Observation => {
      const [startLine, endLine = startLine] = problem.split("-").map(Number);
      return {
        check: "lint",
        rule: "no-wrong",
        identity: `no-wrong:${problem}`,
        severity: "error",
        message,
        location: {
          file: FILE,
          startLine: startLine!,
          startColumn: 1,
          endLine: endLine!,
          endColumn: 9,
        },
      };
    }),
  };
}

/** The new problems that match no old one. Each letter is one line of source. */
function added(
  before: ReturnType<typeof side>,
  after: ReturnType<typeof side>,
): readonly string[] {
  const paired = pairLocationObservations(
    before,
    after,
    changeSetOf([{ path: FILE, status: "modified", addedRanges: [] }]),
  );
  const old = new Set(
    paired.baselineObservations.map((item) => item.comparisonIdentity),
  );
  return paired.targetObservations
    .filter((item) => !old.has(item.comparisonIdentity))
    .map(({ identity }) => identity.split(":")[1]!);
}

describe("pairLocationObservations", () => {
  it("tells a new problem above an old one from the old one", () => {
    expect(added(side("abc", ["2"]), side("axbc", ["2", "3"]))).toEqual(["2"]);
  });

  it("follows a problem that grew by a line", () => {
    expect(added(side("abcde", ["2-4"]), side("abcxde", ["2-5"]))).toEqual([]);
  });

  it("follows an edited line that also moved down", () => {
    expect(added(side("abcd", ["3"]), side("xabyd", ["4"]))).toEqual([]);
    expect(added(side("abcd", ["2-4"]), side("xabyd", ["3-5"]))).toEqual([]);
  });

  it("does not match a problem whose line is gone", () => {
    expect(added(side("abcd", ["2"]), side("acd", ["2"]))).toEqual(["2"]);
  });

  it("follows a problem whose sentence names other things now", () => {
    expect(
      added(
        side("ab", ["2"], "Missing dependencies: '[source]' and '[source]'."),
        side("ax", ["2"], "Missing dependency: '[source]'."),
      ),
    ).toEqual([]);
    expect(added(side("ab", ["2"], "One."), side("ax", ["2"], "Two."))).toEqual(
      ["2"],
    );
  });
});
