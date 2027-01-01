import { describe, expect, it } from "vitest";
import { fillReviewedTemplate } from "../../../../src/core/checks/results/reviewed-substitutions.js";

const ASSIGN = "Type '[source]' is not assignable to type '[source]'.";
const assign = (from: string, to: string) =>
  `Type '${from}' is not assignable to type '${to}'.`;

describe("fillReviewedTemplate", () => {
  it.each([
    ["number", "string | undefined"],
    ["{ name: string; }", "readonly User[]"],
    ["(value: Map<string, any>) => void", "typeof import.meta"],
    ["{ a: string; ... 4 more ...; z: number; }", "keyof Größe"],
  ])("keeps the names and types of %s", (from, to) => {
    expect(fillReviewedTemplate(ASSIGN, assign(from, to))).toBe(
      assign(from, to),
    );
  });

  it.each([
    ['"hunter2"', '"…"'],
    ['"say \\"hi\\" there" | "b"', '"…" | "…"'],
    ['{ "x-key": string; }', '{ "…": string; }'],
    ["4111111111111111", "…"],
    ['import("/Users/someone/app/user").User', 'import("…").User'],
  ])("hides the text and long numbers of %s", (from, shown) => {
    expect(fillReviewedTemplate(ASSIGN, assign(from, "User"))).toBe(
      assign(shown, "User"),
    );
  });

  it.each([
    "/Users/someone/app",
    "`prefix-${string}`",
    "remember to call Dana",
    "private-source",
    "value\u001b[31m",
    "'quoted'",
    '"unfinished',
  ])("refuses %s", (from) => {
    expect(fillReviewedTemplate(ASSIGN, assign(from, "User"))).toBeUndefined();
  });

  it.each(["a", "1", "1.", '"a"', "a ", "a."])(
    "refuses a long run of %j without delay",
    (part) => {
      const value = `${part.repeat(4000)}/`;
      const started = performance.now();
      expect(
        fillReviewedTemplate(ASSIGN, assign(value, value)),
      ).toBeUndefined();
      expect(performance.now() - started).toBeLessThan(2000);
    },
  );

  it("keeps counts and names in backticks", () => {
    expect(
      fillReviewedTemplate(
        "Expected [source] arguments, but got [source].",
        "Expected 1-2 arguments, but got 0.",
      ),
    ).toBe("Expected 1-2 arguments, but got 0.");
    expect(
      fillReviewedTemplate(
        "Unsafe call of [source] typed value.",
        "Unsafe call of a(n) `any` typed value.",
      ),
    ).toBe("Unsafe call of a(n) `any` typed value.");
  });

  it("refuses a message that is not the analyzer's own sentence", () => {
    expect(
      fillReviewedTemplate(ASSIGN, "Something else about 'User'."),
    ).toBeUndefined();
    expect(
      fillReviewedTemplate("Object is possibly 'undefined'.", "Other."),
    ).toBeUndefined();
  });
});
