import { expect, it } from "vitest";
import { pythonChangedPaths } from "../../../../src/features/python/domain/selection.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";

it("selects only changed Python endpoints, preserving rename baselines", () => {
  const changeSet = {
    isEmpty: false,
    files: new Map([
      [
        "new.py",
        {
          path: "new.py",
          previousPath: "old.py",
          status: "renamed",
          addedRanges: [],
        },
      ],
      ["added.pyi", { path: "added.pyi", status: "added", addedRanges: [] }],
      ["gone.py", { path: "gone.py", status: "deleted", addedRanges: [] }],
      ["app.ts", { path: "app.ts", status: "modified", addedRanges: [] }],
    ]),
  } as unknown as ChangeSet;
  expect(pythonChangedPaths(changeSet, "baseline")).toEqual(["old.py"]);
  expect(pythonChangedPaths(changeSet, "target")).toEqual([
    "new.py",
    "added.pyi",
  ]);
});
