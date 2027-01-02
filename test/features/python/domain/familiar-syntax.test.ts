import { expect, it } from "vitest";
import { familiarSyntax } from "../../../../src/features/python/domain/familiar-syntax.js";

it.each([
  ["x = 360./n", "x = 360 /n"],
  ["1. if x else 1_0.", "1  if x else 1_0 "],
  ["    yield\n", "    None \n"],
  ["x = (yield)", "x = (None )"],
  ["with a() as (b, c):", "with a()    (b, c):"],
  ["with a() as \\\n (b):", "with a()    \\\n (b):"],
  ["with a() as b.c, d:", "with a()       , d:"],
  ["with (a() as b, c):", "with-(a()     , c):"],
  ["with (a or b)():", "with-(a or b)():"],
  ["for a, *b in c:", "for a,  b in c:"],
  ["x[a, *b]", "x[a,  b]"],
  ["a\r\nb", "a \nb"],
  ["a\n\n  # c\r\n\f\nb", "a          \nb"],
  ["    case A() | b.C() as d:", "    case A   | b.C       :"],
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
  "else:\n    *a, b = c",
  "f(a, *, b, **c)",
  "a * b",
  "a = b\\\n\n",
  "a\n# c",
  'f"""\n# {a if b else c}\n"""',
  'a = """\n# b """\n',
  "from a import (b as\n    c)",
  "from a import *",
  "with a, b: pass",
  "assert (a)",
])("leaves %j alone", (source) => {
  expect(familiarSyntax(source)).toBe(source);
});
