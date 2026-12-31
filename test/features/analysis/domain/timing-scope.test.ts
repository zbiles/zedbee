import { expect, it } from "vitest";
import {
  scanTimingScope,
  stagedLineCounts,
} from "../../../../src/features/analysis/domain/timing-scope.js";

it("counts added and removed lines without retaining file names", () => {
  expect(stagedLineCounts("1\t2\tsecret.tsx\0")).toEqual({
    added: 1,
    deleted: 2,
  });
  expect(stagedLineCounts("-\t-\tbinary\0")).toBeUndefined();
  expect(stagedLineCounts("invalid\0")).toBeUndefined();
});

it("groups similar edits without exposing paths and distinguishes changed scope", () => {
  const input = {
    policy: { checks: ["types"] },
    files: [
      {
        path: "secret/a.tsx",
        status: "modified",
        addedRanges: [{ start: 5, end: 5 }],
      },
    ],
    checks: [{ checkId: "types", target: { kind: "workspace", id: "secret" } }],
    workspaceSizes: [100],
    lineCounts: { added: 1, deleted: 0 },
  } as const;
  const scope = scanTimingScope(input);
  expect(scope).toMatch(/^[a-f0-9]{64}$/u);
  expect(
    scanTimingScope({
      ...input,
      files: [
        {
          ...input.files[0],
          path: "secret/b.tsx",
          addedRanges: [{ start: 9, end: 9 }],
        },
      ],
    }),
  ).toBe(scope);
  expect(
    scanTimingScope({
      ...input,
      files: [{ ...input.files[0], addedRanges: [{ start: 1, end: 50 }] }],
    }),
  ).not.toBe(scope);
  expect(scanTimingScope({ ...input, policy: { checks: ["lint"] } })).not.toBe(
    scope,
  );
  expect(scanTimingScope({ ...input, workspaceSizes: [500] })).not.toBe(scope);
  expect(
    scanTimingScope({ ...input, lineCounts: { added: 1, deleted: 50 } }),
  ).not.toBe(scope);
});
