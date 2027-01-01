import { describe, expect, it } from "vitest";
import { compareObservationSets } from "../../../../src/core/findings/attribution/compare.js";
import { pairLocationObservations } from "../../../../src/core/findings/attribution/pair-locations.js";
import type { Observation } from "../../../../src/core/findings/types.js";
import { changeSetOf } from "../../../helpers/change-set.js";

const FILE = "src/value.ts";

/** Reports every `any` in the code, as a lint rule would. */
function problems(code: string): Observation[] {
  return code.split("\n").flatMap((text, index) =>
    [...text.matchAll(/\bany\b/gu)].map((match): Observation => {
      const line = index + 1;
      const startColumn = match.index + 1;
      return {
        check: "lint",
        rule: "no-any",
        identity: `no-any:${line}:${startColumn}`,
        severity: "error",
        message: "Unexpected any.",
        location: {
          file: FILE,
          startLine: line,
          startColumn,
          endLine: line,
          endColumn: startColumn + 3,
        },
      };
    }),
  );
}

/** Where the change is blamed for a problem, as `line:column`. */
function blamed(before: string, after: string): readonly string[] {
  const lines = after.split("\n").length;
  const addedRanges = [{ start: 1, end: lines }];
  const paired = pairLocationObservations(
    { files: { [FILE]: before }, observations: problems(before) },
    { files: { [FILE]: after }, observations: problems(after) },
    changeSetOf([{ path: FILE, status: "modified", addedRanges }]),
  );
  return compareObservationSets(
    paired.baselineObservations,
    paired.targetObservations,
    {
      changedPaths: [FILE],
      changedEntityIdentities: [],
      repositoryDelta: false,
      fileDelta: true,
      addedRanges: [{ file: FILE, start: 1, end: lines }],
    },
  )
    .filter(({ attribution }) => attribution.staged)
    .map(({ location }) => `${location!.startLine}:${location!.startColumn}`);
}

describe("an old problem on edited code", () => {
  it.each([
    [
      "indented by a new block",
      "const a: any = 1;\nconst b: any = 2;\n",
      "if (on) {\n  const a: any = 1;\n  const b: any = 2;\n}\n",
    ],
    [
      "indented again, with blank lines and brackets between",
      "function f() {\n    const a: any = 1;\n}\n\nfunction g() {\n    const b: any = 2;\n}\n",
      "function f() {\n  const a: any = 1;\n}\n\nfunction g() {\n  const b: any = 2;\n}\n",
    ],
    ["renamed", "const data: any = 1;\n", "const payload: any = 1;\n"],
    [
      "after a new parameter",
      "function f(a: any) {}\n",
      "async function f(id: string, a: any) {}\n",
    ],
    [
      "under a new comment",
      "const a: any = 1;\n",
      "// Why.\nconst a: any = one;\n",
    ],
    [
      "wrapped onto its own line",
      "function f(a: any, b: string): number {\n  const c: any = a\n}\n",
      "function f(\n  a: any,\n  b: string,\n): number {\n  const c: any = a;\n}\n",
    ],
    [
      "joined onto one line",
      "f(\n  a as any,\n  b as any,\n);\n",
      "f(a as any, b as any);\n",
    ],
  ])("is not blamed when %s", (_name, before, after) => {
    expect(blamed(before, after)).toEqual([]);
  });
});

describe("a new problem on edited code", () => {
  it.each([
    [
      "beside an old one",
      "function f(a: any) {}\n",
      "function f(b: any, a: any) {}\n",
      1,
    ],
    [
      "on a line added above",
      "const a: any = 1;\n",
      "const b: any = 2;\nconst a: any = one;\n",
      1,
    ],
    [
      "inside an old block that was indented",
      "const a: any = 1;\nconst b = 2;\n",
      "if (on) {\n  const a: any = 1;\n  const b: any = 2;\n}\n",
      1,
    ],
    ["in place of a fixed type", "let a: string;\n", "let a: any;\n", 1],
    [
      "twice where one was",
      "let a: any;\n",
      "let b: any;\nlet c: any;\nlet d: any;\n",
      2,
    ],
  ])("is blamed %s", (_name, before, after, count) => {
    expect(blamed(before, after)).toHaveLength(count);
  });

  it("names the new problem, not the old one that moved", () => {
    expect(
      blamed("const a: any = 1;\n", "const b: any = 2;\nconst a: any = 3;\n"),
    ).toEqual(["1:10"]);
    expect(blamed("f(a as any);\n", "f(b as any, a as any);\n")).toHaveLength(
      1,
    );
  });
});
