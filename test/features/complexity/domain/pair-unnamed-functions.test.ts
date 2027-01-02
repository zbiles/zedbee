import { describe, expect, it } from "vitest";
import type { Observation } from "../../../../src/core/findings/types.js";
import { pairUnnamedFunctions } from "../../../../src/features/complexity/domain/pair-unnamed-functions.js";

const FILE = "src/@2/routes.ts";

interface Route {
  readonly path: string;
  readonly answers: readonly string[];
  readonly score?: number;
}

type Naming = (index: number) => string;

const byPosition: Naming = (index) => `anonymous@${index}.0.2`;

/** Blocks of one function that each define a `go`, numbered from the second. */
const sameName: Naming = (index) =>
  `${index === 0 ? "" : `occurrence=${index + 1}/`}function=main/function=go`;

const OLD: Route = { path: "/old", answers: ["a", "b", "c", "d"] };
const NEW: Route = { path: "/new", answers: ["w", "x", "y", "z"] };

/** A file of route handlers, each known only by its position. */
function snapshot(...routes: readonly Route[]) {
  return namedSnapshot(byPosition, routes);
}

function namedSnapshot(naming: Naming, routes: readonly Route[]) {
  const source: string[] = [];
  const observations = routes.map(
    ({ path, answers, score = 9 }, index): Observation => {
      const identity = naming(index);
      const name = identity.split("=").at(-1)!;
      const startLine = source.length + 1;
      source.push(
        `app.get("${path}", (query) => {`,
        ...answers.map((answer) => `  if (query.${answer}) return ${answer};`),
        "});",
      );
      return {
        check: "cyclomaticComplexity",
        rule: "cyclomatic-complexity",
        identity: `function:${FILE}:${identity}`,
        severity: "error",
        message: "Cyclomatic complexity metric.",
        location: { file: FILE, startLine, endLine: source.length },
        entity: { kind: "function", name, file: FILE },
        metric: { name: "cyclomatic-complexity", value: score, limit: 5 },
      };
    },
  );
  return { observations, files: { [FILE]: source.join("\n") } };
}

/** The old score each handler in `after` is compared with, if any. */
function oldScores(
  before: ReturnType<typeof snapshot>,
  after: ReturnType<typeof snapshot>,
) {
  const paired = pairUnnamedFunctions(
    before,
    before.observations,
    after,
    ({ metric }) => metric!.value > metric!.limit!,
  );
  expect(new Set(paired.map(({ identity }) => identity)).size).toBe(
    paired.length,
  );
  return after.observations.map(
    ({ identity }) =>
      paired.find((old) => old.identity === identity)?.metric?.value,
  );
}

describe("pairUnnamedFunctions", () => {
  it("does not give a new handler the score of the one it pushed down", () => {
    expect(oldScores(snapshot(OLD), snapshot(NEW, OLD))).toEqual([
      undefined,
      9,
    ]);
  });

  it("follows a handler that moved down and was edited", () => {
    const simple = { path: "/simple", answers: ["q"], score: 1 };
    const edited = { ...OLD, answers: ["a", "b", "c", "e"] };
    expect(oldScores(snapshot(OLD), snapshot(simple, edited))).toEqual([
      undefined,
      9,
    ]);
  });

  it("follows a function whose name is used again above it", () => {
    const simple = { path: "/simple", answers: ["q"], score: 1 };
    const edited = { ...OLD, answers: ["a", "b", "c", "e"] };
    const named = (...routes: readonly Route[]) =>
      namedSnapshot(sameName, routes);
    expect(oldScores(named(OLD), named(simple, edited))).toEqual([
      undefined,
      9,
    ]);
    expect(oldScores(named(simple, OLD), named(edited))).toEqual([9]);
    expect(oldScores(named(OLD), named(NEW, OLD))).toEqual([undefined, 9]);
  });

  it("counts the copy as new, not the original", () => {
    const copy = { ...OLD, path: "/copy" };
    expect(oldScores(snapshot(OLD), snapshot(copy, OLD))).toEqual([
      undefined,
      9,
    ]);
  });

  it("follows handlers that swapped places", () => {
    expect(
      oldScores(
        snapshot({ ...OLD, score: 7 }, { ...NEW, score: 8 }),
        snapshot(NEW, OLD),
      ),
    ).toEqual([8, 7]);
  });

  it("compares a rewritten handler with what was there", () => {
    const rewritten = { ...NEW, path: OLD.path };
    expect(oldScores(snapshot(OLD), snapshot(rewritten))).toEqual([9]);
  });

  it("does not lend a deleted handler's score to its neighbor", () => {
    expect(oldScores(snapshot(OLD, NEW), snapshot(NEW))).toEqual([9]);
    expect(
      oldScores(snapshot({ ...OLD, score: 50 }, NEW), snapshot(NEW)),
    ).toEqual([9]);
  });

  it("still pairs handlers when the file changed too much to line up", () => {
    const many = (edit: string) =>
      Array.from({ length: 1500 }, (_, index) => ({
        path: `/${index}${edit}`,
        answers: [`a${index}`, `b${index}`, `c${index}`, `d${edit}`],
        score: index + 6,
      }));
    expect(oldScores(snapshot(...many("")), snapshot(...many("x")))).toEqual(
      many("").map(({ score }) => score),
    );
  });
});
