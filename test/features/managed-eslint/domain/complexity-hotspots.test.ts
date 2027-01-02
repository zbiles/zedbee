import { Linter } from "eslint";
import { expect, it } from "vitest";
import { cyclomaticHotspotRule } from "../../../../src/features/managed-eslint/domain/cyclomatic-hotspot-rule.js";
import {
  parseComplexityMetric,
  parseCyclomaticHotspot,
  parseReadabilityHotspot,
} from "../../../../src/features/managed-eslint/domain/metric-message.js";
import { readabilityComplexityRule } from "../../../../src/features/managed-eslint/domain/readability-rule.js";

function messages(lines: readonly string[]): Linter.LintMessage[] {
  return new Linter({ configType: "flat" }).verify(lines.join("\n"), [
    {
      plugins: {
        zedbee: {
          rules: {
            "cyclomatic-hotspot": cyclomaticHotspotRule,
            "readability-complexity": readabilityComplexityRule,
          },
        },
      },
      rules: {
        complexity: ["error", 0],
        "zedbee/cyclomatic-hotspot": "error",
        "zedbee/readability-complexity": "error",
      },
    },
  ]);
}

function found<T>(
  lines: readonly string[],
  parse: (message: Linter.LintMessage) => T | undefined,
): T[] {
  return messages(lines).flatMap((message) => parse(message) ?? []);
}

const branchiest = (...lines: string[]) => found(lines, parseCyclomaticHotspot);
const hardest = (...lines: string[]) =>
  found(lines, ({ message }) => parseReadabilityHotspot(message));

it.each([
  ["a default value", "function f(a = 1) {}"],
  ["||=", "function f(a) { a ||= 1; }"],
  ["&&=", "function f(a) { a &&= 1; }"],
  ["??=", "function f(a) { a ??= 1; }"],
  ["an optional property", "function f(a) { return a?.b; }"],
  ["an optional call", "function f(a) { return a?.(); }"],
  ["a class field", "class A { b = c ? 1 : 2; }"],
  ["a static block", "class A { static { if (c) d(); } }"],
  ["for-in", "function f(a) { for (const b in a) c(); }"],
  ["a case", "function f(a) { switch (a) { case 1: default: } }"],
])("counts %s as one branch, as ESLint does", (_name, source) => {
  expect(
    found([source], parseComplexityMetric)
      .filter(({ name }) => name === "cyclomatic-complexity")
      .map(({ value }) => value),
  ).toEqual([2]);
  expect(branchiest(source)).toEqual([{ line: 1, cost: 1 }]);
});

it.each(["a = 1", "a += 1", "return a.b", "return a()"])(
  "does not count %s as a branch",
  (statement) => {
    expect(branchiest(`function f(a) { ${statement}; }`)).toEqual([
      { line: 0, cost: 0 },
    ]);
  },
);

it("points at the first of two equally branchy places", () => {
  expect(
    branchiest("function f() {", "if (a) b();", "if (c) d();", "}"),
  ).toEqual([{ line: 2, cost: 1 }]);
});

it("points at the place that holds the most branches", () => {
  expect(
    branchiest(
      "function f() {",
      "if (a) b();",
      "for (const c of d) {",
      "if (c) e();",
      "}",
      "}",
    ),
  ).toEqual([{ line: 3, cost: 2 }]);
});

it("points at the first of two equally nested decisions", () => {
  expect(hardest("function f() {", "if (a) b();", "if (c) d();", "}")).toEqual([
    { line: 2, cost: 1 },
  ]);
});

it("points at the most deeply nested decision", () => {
  expect(
    hardest("function f() {", "if (a) {", "if (b) c();", "}", "}"),
  ).toEqual([{ line: 3, cost: 2 }]);
});
