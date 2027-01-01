import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { withJscpdReport } from "../../../../src/features/duplication/data/run-jscpd.js";

const IMPORTS = `import {
  a, b, c, d, e, f,
  // the user's own
  g, h, i, j, k, l,
  m, n, o, p, q, r,
} from "./x.js";
import z from "y";
import "side-effect";
`;

const ALIASES = `import A = Shapes.Circle;
import B = Shapes.Square;
import C = Shapes.Triangle;
import D = Shapes.Hexagon;
import E = Shapes.Octagon;
import F = Shapes.Ellipse;
`;

const total = (name: string) => `export function ${name}(items) {
  let total = 0;
  for (const item of items) {
    const base = item.price * item.count;
    if (base < 0) throw new Error("negative");
    total += Math.round(base * 100) / 100;
  }
  return total;
}
`;

describe("withJscpdReport", () => {
  let root: string;
  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), "swarm-jscpd-")));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  /** First and last line, in `a.ts`, of everything the two files share. */
  async function sharedLines(a: string, b: string): Promise<unknown> {
    await writeFile(join(root, "a.ts"), a);
    await writeFile(join(root, "b.ts"), b);
    return withJscpdReport(
      {
        root,
        files: ["a.ts", "b.ts"],
        threshold: 0,
        settings: { minLines: 5, minTokens: 20, mode: "mild" },
        signal: new AbortController().signal,
      },
      (report) => {
        const { duplicates } = report as {
          duplicates: {
            firstFile: { startLoc: { line: number }; endLoc: { line: number } };
          }[];
        };
        return Promise.resolve(
          duplicates.map(({ firstFile }) => [
            firstFile.startLoc.line,
            firstFile.endLoc.line,
          ]),
        );
      },
    );
  }

  it("does not report files that import the same things", async () => {
    await expect(
      sharedLines(
        `"use client";\n${IMPORTS}${total("one")}`,
        `"use client";\n${IMPORTS}export const two = [a, b, "two"];\n`,
      ),
    ).resolves.toEqual([]);
  });

  it("still reports a copied function below the same imports", async () => {
    await expect(
      sharedLines(IMPORTS + total("one"), IMPORTS + total("two")),
    ).resolves.toEqual([[9, 17]]);
  });

  it("does not hide code that follows an import alias", async () => {
    await expect(
      sharedLines(
        `${ALIASES}export const one = "one";\n`,
        `${ALIASES}export const two = "two";\n`,
      ),
    ).resolves.toEqual([[1, 7]]);
  });
});
