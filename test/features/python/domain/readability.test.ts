import { describe, expect, it } from "vitest";
import { parser } from "@lezer/python";
import { scorePythonReadability as scoreWithParser } from "../../../../src/features/python/domain/readability.js";

const scorePythonReadability = (source: string) =>
  scoreWithParser(source, parser);

describe("Python readability", () => {
  it("scores nested decisions and resets nested function depth", async () => {
    const result = await scorePythonReadability(
      `def outer(a, b):\n    if a:\n        if b:\n            pass\n    def inner():\n        if a and b:\n            pass\n    return inner\n`,
    );
    expect(
      result.map(({ name, score, startLine, endLine }) => ({
        name,
        score,
        startLine,
        endLine,
      })),
    ).toEqual([
      { name: "outer", score: 3, startLine: 1, endLine: 8 },
      { name: "inner", score: 2, startLine: 5, endLine: 7 },
    ]);
  });
});

it("ignores code-like strings and scores elif and logical segments", async () => {
  const [metric] = await scorePythonReadability(
    `def f(a, b, c):\n    text = "if x and y: for z"\n    if a and b or c:\n        pass\n    elif b:\n        pass\n`,
  );
  expect(metric?.score).toBe(4);
});

it("rejects malformed syntax without including source text", async () => {
  await expect(
    scorePythonReadability("def secret_example(:\n"),
  ).rejects.toThrow("Python source could not be parsed.");
});

it("scores match, comprehensions, except and conditional expressions", async () => {
  const [metric] = await scorePythonReadability(`def f(xs, flag):
    try:
        match flag:
            case True:
                return [x if flag else 0 for x in xs if x]
    except ValueError:
        return []
`);
  // match + conditional + comprehension for and if nested inside match + except
  expect(metric?.score).toBe(9);
});

it("distinguishes properties, overloads, and assigned lambdas across line shifts", async () => {
  const text = `class A:
    @property
    def x(self): return 1
    @x.setter
    def x(self, value): pass

@overload
def f(x: int) -> int: ...
@overload
def f(x: str) -> str: ...
a = lambda x: x
b = lambda y: y
`;
  const metrics = await scorePythonReadability(text);
  const shifted = await scorePythonReadability("\n\n" + text);
  const reordered = await scorePythonReadability(
    text.replace(
      "@overload\ndef f(x: int) -> int: ...\n@overload\ndef f(x: str) -> str: ...",
      "@overload\ndef f(x: str) -> str: ...\n@overload\ndef f(x: int) -> int: ...",
    ),
  );
  expect(metrics[2]?.identity).toBe(reordered[3]?.identity);
  expect(metrics[3]?.identity).toBe(reordered[2]?.identity);
  expect(new Set(metrics.map((m) => m.identity)).size).toBe(6);
  expect(metrics.map((m) => m.identity)).toEqual(
    shifted.map((m) => m.identity),
  );
});

it("does not nest finally under except", async () => {
  const [metric] = await scorePythonReadability(`def f():
    try:
        pass
    except ValueError:
        if x: pass
    finally:
        if y: pass
`);
  expect(metric?.score).toBe(4);
});

it("refuses to score when an unknown block header may hide the code below", async () => {
  await expect(
    scorePythonReadability(
      "def f(x):\n    match x:\n        case 'a' 'b':\n            pass\n    if x:\n        pass\n",
    ),
  ).rejects.toThrow("Python source could not be parsed.");
});

it.each([40, 400])(
  "scores a function that opens a bracketed group of %i arguments",
  async (count) => {
    const values = Array.from({ length: count }, (_, at) => `v${at}`);
    const source = `def first(a):
    with (
        patch(${values.join(", ")}) as one,
        patch(a),
    ):
        pass

def second(a):
    if a:
        pass
`;
    expect(
      (await scorePythonReadability(source)).map(
        ({ name, score, startLine, endLine }) => [
          name,
          score,
          startLine,
          endLine,
        ],
      ),
    ).toEqual([
      ["first", 0, 1, 6],
      ["second", 1, 8, 10],
    ]);
  },
);
