import { Worker } from "node:worker_threads";
import * as diff from "diff";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  formattingChanges,
  insertionRange,
} from "../../../../src/features/formatting/data/format-diff.js";
import {
  mergeLineRanges,
  type LineRange,
} from "../../../../src/core/git/change-set.js";

vi.mock("diff", { spy: true });

/** Every line of text, with the newline that ends it. */
const linesOf = (text: string) => text.split(/(?<=\n)/u).filter(Boolean);

/** Whether `part` appears in `whole` in order, with other lines between. */
function isSubsequence(part: readonly string[], whole: readonly string[]) {
  let at = 0;
  for (const line of whole) if (line === part[at]) at++;
  return at === part.length;
}

/** Plain jsdiff of the text, when no line at its start or end is shared. */
function comparedRanges(source: string, formatted: string): LineRange[] {
  const ranges: LineRange[] = [];
  let line = 1;
  let removed = false;
  for (const change of diff.diffLines(source, formatted)) {
    if (change.removed)
      ranges.push({ start: line, end: line + change.count - 1 });
    else if (change.added && !removed) ranges.push({ start: line, end: line });
    removed = change.removed;
    if (!change.added) line += change.count;
  }
  return mergeLineRanges(ranges);
}

/** Every source line the formatter would change. */
async function changedRanges(
  source: string,
  formatted: string,
  options?: Parameters<typeof formattingChanges>[2],
): Promise<LineRange[]> {
  const changes = await formattingChanges(source, formatted, options);
  const sourceLines = Math.max(1, linesOf(source).length);
  return mergeLineRanges([
    ...changes.rewritten,
    ...changes.insertions.map((added) => insertionRange(added, sourceLines)),
  ]);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("formattingChanges", () => {
  it("does not run a quadratic diff for a fully reformatted catalog", async () => {
    const entries = Array.from(
      { length: 8_000 },
      (_, index) => `"item${index}":${index}`,
    );
    const source = `{\n${entries.join(",\n")}\n}\n`;
    const formatted = `{\n${entries.map((line) => `  ${line.replace(":", ": ")}`).join(",\n")}\n}\n`;
    const compare = vi.mocked(diff.diffLines);

    expect(await changedRanges(source, formatted)).toEqual([
      { start: 2, end: 8001 },
    ]);
    expect(compare).not.toHaveBeenCalled();
  });

  it("finds the one kept line and the one split line of a large restyled file", async () => {
    const block = (at: number) => `if (a${at}) {\n\tb('${at}')\n}\n\n`;
    const source =
      Array.from({ length: 20_000 }, (_, at) => block(at)).join("") +
      "kept();\ncall(one, two)\n";
    const formatted = source
      .replaceAll(/\t(.*)'(.*)'\)/gu, '  $1"$2");')
      .replace("call(one, two)", "call(\n  one,\n  two,\n);");

    const ranges = await changedRanges(source, formatted);

    expect(ranges).toHaveLength(20_001);
    expect(ranges[0]).toEqual({ start: 2, end: 2 });
    expect(ranges.at(-1)).toEqual({ start: 80_002, end: 80_002 });
  });

  it("does not report lines at the end that the formatter keeps", async () => {
    const added = "\n\ndef g(a, b):\n    return b\n";
    expect(
      await changedRanges(
        `import os\n\ndef f(a,b):\n    return {'k':a}\n${added}`,
        `import os\n\n\ndef f(a, b):\n    return {"k": a}\n${added}`,
      ),
    ).toEqual([{ start: 3, end: 4 }]);
  });

  it("explains every change for every short repeated-line input", async () => {
    const inputs = [""];
    let previous = [""];
    for (let length = 1; length <= 4; length++) {
      previous = previous.flatMap((prefix) =>
        ["a\n", "b\n", "\n"].map((line) => prefix + line),
      );
      inputs.push(...previous);
    }
    for (const source of inputs)
      for (const formatted of inputs) {
        const ranges = await changedRanges(source, formatted);
        const reported = (at: number) =>
          ranges.some(({ start, end }) => start <= at + 1 && at + 1 <= end);
        const label = JSON.stringify({ source, formatted, ranges });
        expect(ranges.length > 0, label).toBe(source !== formatted);
        const before = linesOf(source);
        const after = linesOf(formatted);
        const kept = before.filter((_, at) => !reported(at));
        expect(isSubsequence(kept, after), label).toBe(true);
        for (const { start, end } of ranges) {
          expect(start, label).toBeGreaterThanOrEqual(1);
          expect(end, label).toBeLessThanOrEqual(Math.max(1, before.length));
        }
      }
  });

  it.each([
    ["", "a", 1, 1],
    ["a", "", 1, 1],
    ["a", "a\n", 1, 1],
    ["a\n", "a", 1, 1],
    ["a\r\nb\r\n", "a\nb\n", 1, 2],
    ["\r", "\r\n", 1, 1],
    ["a\nb\n", "a\nb\nc\n", 2, 2],
    ["a\nb\nc\n", "a\nc\n", 2, 2],
    ["a\n\nb\n", "a\n\n\nb\n", 3, 3],
  ])("reports %j -> %j at lines %i to %i", async (...row) => {
    const [source, formatted, start, end] = row;
    expect(await changedRanges(source, formatted)).toEqual([{ start, end }]);
  });

  it("rejects an already cancelled comparison", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      changedRanges("a", "b", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reports incomplete work when its comparison budget is exhausted", async () => {
    await expect(
      changedRanges("a", "b", { timeoutMs: 0 }),
    ).rejects.toMatchObject({ code: "FORMATTING_DIFF_TIMEOUT" });
  });

  it("can cancel and stop a costly ambiguous comparison", async () => {
    const controller = new AbortController();
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    const pending = changedRanges(
      "a\nb\n".repeat(4000),
      "a\nc\n".repeat(4000),
      { signal: controller.signal },
    );
    queueMicrotask(() => controller.abort());
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("returns exact ranges from the worker and stops it after success", async () => {
    const source = `x\n${"a\nb\n".repeat(300)}y\n`;
    const formatted = `z\n${"a\nc\n".repeat(300)}w\n`;
    const expected = comparedRanges(source, formatted);
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    expect(await changedRanges(source, formatted)).toEqual(expected);
    expect(terminate).toHaveBeenCalledOnce();
  });

  it("stops the worker on timeout without returning partial ranges", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const terminate = vi.spyOn(Worker.prototype, "terminate");
    const pending = changedRanges(
      "a\nb\n".repeat(4000),
      "a\nc\n".repeat(4000),
      { timeoutMs: 1000 },
    );
    const result = expect(pending).rejects.toMatchObject({
      code: "FORMATTING_DIFF_TIMEOUT",
    });
    vi.advanceTimersByTime(1000);
    await result;
    expect(terminate).toHaveBeenCalledOnce();
  });
});
