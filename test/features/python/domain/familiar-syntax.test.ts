import { expect, it } from "vitest";
import { familiarSyntax } from "../../../../src/features/python/domain/familiar-syntax.js";

it.each([
  ["x = 360./n", "x = 360 /n"],
  ["1. if x else 1_0.", "1  if x else 1_0 "],
  ["    yield\n", "    None \n"],
  ["x = (yield)", "x = (None )"],
  ["with a() as (b, c):", "with a()    (b, c):"],
  ["with a() as [b, c]:", "with a()    [b, c]:"],
])("rewrites %j without moving anything", (source, familiar) => {
  expect(familiarSyntax(source)).toBe(familiar);
  expect(familiar).toHaveLength(source.length);
});

it.each([
  "1.5 + .5 + 1.e5 + a1.b + a[1].b + 1..real",
  "yield x",
  "yield from (a)",
  "yielded = 1",
  "import a as b",
  "with a as b, c as d: pass",
  "assert (a)",
])("leaves %j alone", (source) => {
  expect(familiarSyntax(source)).toBe(source);
});
