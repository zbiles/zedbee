import { expect, it } from "vitest";
import { pairSourceMoveLocations } from "../../../../../src/features/check-engine/domain/results/pair-source-moves.js";
import { collectMetricEntitySpans } from "../../../../../src/core/findings/attribution/entities.js";
import { buildSourceMoveMap } from "../../../../../src/core/findings/attribution/source-moves.js";
import type { Observation } from "../../../../../src/core/findings/types.js";

it("leaves problems in code that did not move to be paired by place", () => {
  const observation: Observation = {
    check: "reactCorrectness",
    rule: "react/no-unescaped-entities",
    identity: "diagnostic",
    severity: "error",
    message: "redacted",
    comparisonIdentity: "apostrophe",
    location: { file: "file.jsx", startLine: 1, startColumn: 12 },
  };
  const both = { baseline: [observation], target: [observation] };
  const moves = { pairs: [], ambiguous: [], unmatched: [], diagnostics: [] };
  expect(
    pairSourceMoveLocations(both, moves, { baseline: {}, target: {} }),
  ).toEqual({ moved: { baseline: [], target: [] }, left: both });
});
it("maps the exact JSX token offset across a formatting edit without exposing source", () => {
  const before = "export function Debt() { return <p>It's debt</p>; }";
  const after =
    "export function Debt() {\n  // explanation\n  return <p>It's debt</p>;\n}";
  const moves = buildSourceMoveMap({
    baseline: {
      "old.jsx": {
        source: before,
        entities: collectMetricEntitySpans(before, "old.jsx"),
        policyIdentity: "same",
      },
    },
    target: {
      "new.jsx": {
        source: after,
        entities: collectMetricEntitySpans(after, "new.jsx"),
        policyIdentity: "same",
      },
    },
    changes: new Map([
      ["old.jsx", { path: "old.jsx", status: "deleted", addedRanges: [] }],
      ["new.jsx", { path: "new.jsx", status: "added", addedRanges: [] }],
    ]),
  });
  const observation: Observation = {
    check: "reactCorrectness",
    rule: "react/no-unescaped-entities",
    identity: "diagnostic",
    severity: "error",
    message: "redacted",
    comparisonIdentity: "apostrophe",
    location: {
      file: "old.jsx",
      startLine: 1,
      startColumn: before.indexOf("'") + 1,
    },
  };
  const target = {
    ...observation,
    location: {
      file: "new.jsx",
      startLine: 3,
      startColumn: after.split("\n")[2]!.indexOf("'") + 1,
    },
  };
  const files = {
    baseline: { "old.jsx": before },
    target: { "new.jsx": after },
  };
  const { moved, left } = pairSourceMoveLocations(
    { baseline: [observation], target: [target] },
    moves,
    files,
  );
  expect(left).toEqual({ baseline: [], target: [] });
  expect(moved.baseline[0]!.comparisonIdentity).toBe(
    moved.target[0]!.comparisonIdentity,
  );
  const other = { ...target, comparisonIdentity: "quotation" };
  expect(
    pairSourceMoveLocations(
      { baseline: [observation], target: [other] },
      moves,
      files,
    ).left,
  ).toEqual({ baseline: [observation], target: [other] });
});
