import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { diffChars } from "diff";
import { describe, expect, it } from "vitest";
import { applyFixPlan } from "../../../../src/features/fix/domain/apply-plan.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { prepared } from "./apply-plan-fixture.js";

describe("applyFixPlan", () => {
  it("maps exact edits across unrelated working changes without searching repeated text", async () => {
    const fixture = await createInspectionFixture();
    const base = "const target = target;\n";
    const working = "// before\nconst target = target;\n// after\n";
    const changes = diffChars(base, working);
    expect(
      changes.filter((change) => change.added).map((change) => change.value),
    ).toEqual(["// before\n", "// after\n"]);
    await fixture.write("src/value.ts", working);

    const result = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", working, [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: base,
          edits: [
            {
              findingId: "one",
              severity: "error",
              start: 6,
              end: 12,
              replacement: "answer",
            },
          ],
        },
      ]),
    );

    expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
      "// before\nconst answer = target;\n// after\n",
    );
    expect(result).toMatchObject({
      exitCode: 0,
      appliedFixes: 1,
      changedFiles: ["src/value.ts"],
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("skips an exact range changed in the working file", async () => {
    const fixture = await createInspectionFixture();
    const base = "const target = 1;\n";
    const working = "const custom = 1;\n";
    await fixture.write("src/value.ts", working);

    const result = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", working, [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: base,
          edits: [
            {
              findingId: "one",
              severity: "error",
              start: 6,
              end: 12,
              replacement: "answer",
            },
          ],
        },
      ]),
    );

    expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
      working,
    );
    expect(result.issues).toEqual([
      expect.objectContaining({ kind: "conflict", file: "src/value.ts" }),
    ]);
  });

  it("combines non-overlapping candidates from one staged source", async () => {
    const fixture = await createInspectionFixture();
    const source = "const one = 1;;\nconst two = 2;;\n";
    await fixture.write("src/value.ts", source);
    const result = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", source, [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: source,
          edits: [
            {
              findingId: "one",
              severity: "error",
              start: 14,
              end: 15,
              replacement: "",
            },
          ],
        },
        {
          kind: "exact-file",
          checkId: "reactCorrectness",
          file: "src/value.ts",
          baseSource: source,
          edits: [
            {
              findingId: "two",
              severity: "warning",
              start: 30,
              end: 31,
              replacement: "",
            },
          ],
        },
      ]),
    );
    expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
      "const one = 1;\nconst two = 2;\n",
    );
    expect(result.appliedFixes).toBe(2);
  });

  it.each([
    ["start", "abc", 0, "X", "Xabc"],
    ["middle", "abc", 1, "Y", "aYbc"],
    ["end", "abc", 3, "Z", "abcZ"],
  ])(
    "applies an unchanged-file zero-width exact insertion at %s",
    async (_position, source, offset, replacement, expected) => {
      const fixture = await createInspectionFixture();
      await fixture.write("src/value.ts", source);
      const result = await applyFixPlan(
        prepared(fixture.root, "src/value.ts", source, [
          {
            kind: "exact-file",
            checkId: "lint",
            file: "src/value.ts",
            baseSource: source,
            edits: [
              {
                findingId: "insert",
                severity: "error",
                start: offset,
                end: offset,
                replacement,
              },
            ],
          },
        ]),
      );
      expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
        expected,
      );
      expect(result).toMatchObject({ exitCode: 0, appliedFixes: 1 });
    },
  );

  it("conservatively conflicts with a working insertion at the same base boundary", async () => {
    const fixture = await createInspectionFixture();
    const base = "abc";
    const working = "aXbc";
    await fixture.write("src/value.ts", working);
    const result = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", working, [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: base,
          edits: [
            {
              findingId: "insert",
              severity: "error",
              start: 1,
              end: 1,
              replacement: "Y",
            },
          ],
        },
      ]),
    );
    expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
      working,
    );
    expect(result.issues).toEqual([
      expect.objectContaining({ kind: "conflict", file: "src/value.ts" }),
    ]);
  });

  it.each([
    ["start", "aXbc", "aXBc"],
    ["end", "abXc", "aBXc"],
  ])(
    "preserves an unrelated working insertion at the non-zero exact range %s boundary",
    async (_boundary, working, expected) => {
      const fixture = await createInspectionFixture();
      const base = "abc";
      await fixture.write("src/value.ts", working);
      const result = await applyFixPlan(
        prepared(fixture.root, "src/value.ts", working, [
          {
            kind: "exact-file",
            checkId: "lint",
            file: "src/value.ts",
            baseSource: base,
            edits: [
              {
                findingId: "replace",
                severity: "error",
                start: 1,
                end: 2,
                replacement: "B",
              },
            ],
          },
        ]),
      );
      expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
        expected,
      );
      expect(result).toMatchObject({ exitCode: 0, appliedFixes: 1 });
    },
  );

  it.each([
    ["start", 1, "aYBc"],
    ["end", 2, "aBYc"],
  ])(
    "applies a zero-width exact insertion touching a non-zero exact range %s endpoint",
    async (_endpoint, offset, expected) => {
      const fixture = await createInspectionFixture();
      const source = "abc";
      await fixture.write("src/value.ts", source);
      const result = await applyFixPlan(
        prepared(fixture.root, "src/value.ts", source, [
          {
            kind: "exact-file",
            checkId: "lint",
            file: "src/value.ts",
            baseSource: source,
            edits: [
              {
                findingId: "replace",
                severity: "error",
                start: 1,
                end: 2,
                replacement: "B",
              },
            ],
          },
          {
            kind: "exact-file",
            checkId: "reactCorrectness",
            file: "src/value.ts",
            baseSource: source,
            edits: [
              {
                findingId: "insert",
                severity: "warning",
                start: offset,
                end: offset,
                replacement: "Y",
              },
            ],
          },
        ]),
      );
      expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
        expected,
      );
      expect(result).toMatchObject({ exitCode: 0, appliedFixes: 2 });
    },
  );

  it("keeps two zero-width exact insertions at one boundary as a conflict", async () => {
    const fixture = await createInspectionFixture();
    const source = "abc";
    await fixture.write("src/value.ts", source);
    const result = await applyFixPlan(
      prepared(fixture.root, "src/value.ts", source, [
        {
          kind: "exact-file",
          checkId: "lint",
          file: "src/value.ts",
          baseSource: source,
          edits: [
            {
              findingId: "first",
              severity: "error",
              start: 1,
              end: 1,
              replacement: "X",
            },
          ],
        },
        {
          kind: "exact-file",
          checkId: "reactCorrectness",
          file: "src/value.ts",
          baseSource: source,
          edits: [
            {
              findingId: "second",
              severity: "warning",
              start: 1,
              end: 1,
              replacement: "Y",
            },
          ],
        },
      ]),
    );
    expect(await readFile(join(fixture.root, "src/value.ts"), "utf8")).toBe(
      source,
    );
    expect(result.issues).toEqual([
      expect.objectContaining({ kind: "conflict", file: "src/value.ts" }),
    ]);
  });
});
