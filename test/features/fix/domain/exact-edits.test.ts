import { describe, expect, it, vi } from "vitest";
import { diffChars } from "diff";
import {
  composeExactFixes,
  createExactEditMapping,
  exactFixesOverlap,
  overlappingExactEdits,
} from "../../../../src/features/fix/domain/exact-edits.js";
import { planCandidates } from "../../../../src/features/fix/domain/plan-candidates.js";
import type { ExactFixEdit } from "../../../../src/core/checks/contract/fix-candidate.js";

vi.mock("diff", async (actual) => {
  const module = await actual<typeof import("diff")>();
  return { ...module, diffChars: vi.fn(module.diffChars) };
});

const edit = (start: number, end: number): ExactFixEdit => ({
  start,
  end,
  replacement: "FIX",
  findingId: `${start}:${end}`,
  severity: "error",
});

describe("per-file exact-edit mapping", () => {
  it("preserves insertions and working changes at range boundaries", () => {
    expect(composeExactFixes("abc", "aXbc", [edit(1, 2)])).toBe("aXFIXc");
    expect(composeExactFixes("abc", "abXc", [edit(1, 2)])).toBe("aFIXXc");
    expect(composeExactFixes("abc", "aXbc", [edit(1, 1)])).toBeUndefined();
    expect(composeExactFixes("abcd", "ad", [edit(1, 1)])).toBeUndefined();
    expect(composeExactFixes("abcd", "ad", [edit(3, 3)])).toBeUndefined();
    expect(composeExactFixes("abc", "abc", [edit(3, 3)])).toBe("abcFIX");
    expect(composeExactFixes("", "", [edit(0, 0)])).toBe("FIX");
    expect(composeExactFixes("a😀b", "Xa😀b", [edit(1, 3)])).toBe("XaFIXb");
  });

  it("leaves an edit alone when the working text already has it", () => {
    expect(composeExactFixes("abc", "aFIXc", [edit(1, 2)])).toBe("aFIXc");
    expect(composeExactFixes("abc", "XaFIXcY", [edit(1, 2)])).toBe("XaFIXcY");
    expect(composeExactFixes("abc", "aFIXbc", [edit(1, 1)])).toBe("aFIXbc");
    expect(composeExactFixes("abc", "FIX", [edit(0, 3)])).toBe("FIX");
    expect(composeExactFixes("abc", "aFIX!c", [edit(1, 2)])).toBeUndefined();
    expect(composeExactFixes("abc", "aX\nFIXc", [edit(1, 2)])).toBe("aX\nFIXc");
    expect(composeExactFixes("abc", "aFIX\nXc", [edit(1, 2)])).toBe("aFIX\nXc");
    expect(composeExactFixes("abc", "aFIX", [edit(1, 2)])).toBeUndefined();
  });

  it("refuses overlapping edits instead of garbling the file", () => {
    expect(
      composeExactFixes("abcdef", "abcdef", [edit(1, 4), edit(2, 5)]),
    ).toBeUndefined();
    expect(composeExactFixes("abcd", "abcd", [edit(1, 2), edit(2, 3)])).toBe(
      "aFIXFIXd",
    );
  });

  it("moves every edit onto exactly the text it had in the base", () => {
    const base = "abcabcab";
    const versions = [
      "Xabcabcab",
      "abcXabcab",
      "abcabcabX",
      "bcabcab",
      "abcab",
    ];
    for (const working of versions) {
      const mapping = createExactEditMapping(base, working)!;
      for (let start = 0; start < base.length; start++)
        for (let end = start + 1; end <= base.length; end++) {
          const place = mapping.mapEdit(edit(start, end));
          if (place !== undefined)
            expect(working.slice(place.start, place.end)).toBe(
              base.slice(start, end),
            );
        }
    }
  });

  it("uses one diff for a thousand exact edits and preserves partial skips", () => {
    const base = "abcdefghij".repeat(10_000);
    const edits = Array.from({ length: 1_000 }, (_, index) =>
      edit(index * 100 + 1, index * 100 + 2),
    );
    vi.mocked(diffChars).mockClear();
    const planned = planCandidates(
      [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "a.ts",
          baseSource: base,
          edits,
          working: { sha256: "unused", fixes: edits },
        },
      ],
      new Map([
        [
          "a.ts",
          {
            path: "a.ts",
            content: `X${base.slice(1)}`,
            sha256: "unused",
            mode: 0o644,
            hasUnstagedChanges: true,
          },
        ],
      ]),
    );
    expect(diffChars).toHaveBeenCalledTimes(1);
    expect(
      planned.candidates[0]?.kind === "exact-file" &&
        planned.candidates[0].edits,
    ).toHaveLength(1_000);
    const partial = planCandidates(
      [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "a.ts",
          baseSource: "abcdef",
          edits: [edit(1, 2), edit(4, 5)],
          working: { sha256: "unused", fixes: [edit(4, 5)] },
        },
      ],
      new Map([
        [
          "a.ts",
          {
            path: "a.ts",
            content: "aXcdef",
            sha256: "unused",
            mode: 0o644,
            hasUnstagedChanges: true,
          },
        ],
      ]),
    );
    expect(partial.items.map((item) => [item.status, item.fixes])).toEqual([
      ["skipped", 1],
      ["applicable", 1],
    ]);
  });

  it("reports exhausted mapping as a skip without inventing a working conflict", () => {
    vi.mocked(diffChars).mockReturnValueOnce(undefined as never);
    const planned = planCandidates(
      [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "a.ts",
          baseSource: "abc",
          edits: [edit(1, 2)],
        },
      ],
      new Map([
        [
          "a.ts",
          {
            path: "a.ts",
            content: "xyz",
            sha256: "unused",
            mode: 0o644,
            hasUnstagedChanges: true,
          },
        ],
      ]),
    );
    expect(planned.candidates).toHaveLength(0);
    expect(planned.items[0]).toMatchObject({
      status: "skipped",
      reason:
        "Managed exact fixes could not be mapped within the preview time limit.",
    });
  });

  it("matches pairwise overlap semantics across all interval and insertion combinations", () => {
    const edits: ExactFixEdit[] = [];
    for (let start = 0; start < 20; start++)
      for (let end = start; end <= 20; end++) edits.push(edit(start, end));
    // Several differently ordered subsets exercise nesting, touching, duplicate and interior insertions.
    for (let seed = 0; seed < 30; seed++) {
      const sample = edits
        .filter((_, index) => (index * 17 + seed) % 11 === 0)
        .reverse();
      sample.push(edit(seed % 10, seed % 10), edit(seed % 10, seed % 10));
      const expected = new Set(
        sample.filter((left, index) =>
          sample.some(
            (right, other) => index !== other && exactFixesOverlap(left, right),
          ),
        ),
      );
      expect(overlappingExactEdits(sample)).toEqual(expected);
    }
  });

  it("queries reused mappings without allocating source-length offset arrays", () => {
    const mapping = createExactEditMapping(
      "a".repeat(100_000),
      `X${"a".repeat(100_000)}`,
    )!;
    for (let position = 1; position < 100_000; position += 100)
      expect(mapping.mapEdit(edit(position, position + 1))).toEqual({
        start: position + 1,
        end: position + 2,
        isApplied: false,
      });
  });
});
