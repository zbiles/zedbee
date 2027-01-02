import { describe, expect, it, vi } from "vitest";
import { countLines, pairByLines } from "../../src/shared/line-similarity.js";

const BODY = ["one()", "two()", "three()", "four()", "five()"];

const code = (name: string, body: readonly string[] = BODY) => ({
  name,
  lines: vi.fn(() => countLines([`start ${name}`, ...body, "}"])),
});
type Code = ReturnType<typeof code>;

const pairs = (
  nexts: readonly Code[],
  olds: readonly Code[],
  needed: "most" | "all" | "never" = "most",
) =>
  [...pairByLines(nexts, olds, () => needed)].map(([next, old]) => [
    next.name,
    old.name,
  ]);

describe("pairByLines", () => {
  it("pairs code when most of its lines stay", () => {
    const edited = code("b", BODY.with(0, "changed()"));
    expect(pairs([edited], [code("a")])).toEqual([["b", "a"]]);
    expect(pairs([code("b", ["other()"])], [code("a")])).toEqual([]);
  });

  it("can ask for every line, or rule a pair out", () => {
    expect(pairs([code("a")], [code("a")], "all")).toEqual([["a", "a"]]);
    expect(pairs([code("b")], [code("a")], "all")).toEqual([]);
    expect(pairs([code("a")], [code("a")], "never")).toEqual([]);
  });

  it("prefers the closest code, then the closest length", () => {
    const near = code("near");
    const far = code("far", BODY.with(0, "changed()"));
    expect(pairs([code("b")], [far, near])).toEqual([["b", "near"]]);
    const inner = code("inner", BODY.slice(1));
    const outer = code("outer", [...BODY.slice(1), "return inner"]);
    const renamed = code("renamed", [...BODY.slice(1), "return renamed"]);
    expect(pairs([renamed], [inner, outer])).toEqual([["renamed", "outer"]]);
  });

  it("does not choose between code that fits equally well", () => {
    expect(pairs([code("c")], [code("a"), code("b")])).toEqual([]);
    expect(pairs([code("b"), code("c")], [code("a")])).toEqual([]);
  });

  it("counts lines once, and only for pairs that are possible", () => {
    const nexts = [code("c"), code("d")];
    const olds = [code("a"), code("b")];
    pairs(nexts, olds, "never");
    for (const { lines } of [...nexts, ...olds])
      expect(lines).not.toHaveBeenCalled();
    pairs(nexts, olds);
    for (const { lines } of [...nexts, ...olds])
      expect(lines).toHaveBeenCalledOnce();
  });
});
