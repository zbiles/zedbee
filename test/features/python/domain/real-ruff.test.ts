import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { changeSetFromMap } from "../../../../src/core/git/change-set.js";
import type { PythonCheckId } from "../../../../src/features/python/domain/adapters.js";
import { createPythonAnalysis } from "../../../../src/features/python/domain/session.js";

const parser = fileURLToPath(
  new URL(
    "../../../../node_modules/@lezer/python/dist/index.js",
    import.meta.url,
  ),
);

interface Edit {
  readonly before: string;
  readonly after: string;
  /** One-based lines of `after` that the change added. */
  readonly added: readonly number[];
}

/** Each finding of one check on an edited file, and whether it is blamed. */
async function findings(
  id: PythonCheckId,
  { before, after, added }: Edit,
  max = 1,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "python-ruff-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const snapshots = {
    baselineDir: join(root, "before"),
    targetDir: join(root, "after"),
  };
  await mkdir(snapshots.baselineDir);
  await mkdir(snapshots.targetDir);
  await writeFile(join(snapshots.baselineDir, "app.py"), before);
  await writeFile(join(snapshots.targetDir, "app.py"), after);
  const addedRanges = added.map((line) => ({ start: line, end: line }));
  const context = {
    snapshots,
    changeSet: changeSetFromMap(
      new Map([
        ["app.py", { path: "app.py", status: "modified", addedRanges }],
      ]),
      false,
    ),
    target: { id: "python", kind: "repository", relativeRoot: "." },
    signal: new AbortController().signal,
    policyForFile: (check: string) => ({
      severity: check === id ? "error" : "off",
      engine: "managed",
      max,
      blockWorsening: true,
    }),
  } as unknown as CheckRunContext;
  const run = createPythonAnalysis({
    status: "available",
    executable: process.env.ZEDBEE_TEST_RUFF!,
    parser,
    cleanup: async () => {},
  });
  return (await run(id, context)).findings.map(
    ({ rule, location, attribution }) =>
      `${attribution.staged ? "new" : "old"} ${rule} ${location?.startLine}`,
  );
}

describe.skipIf(!process.env.ZEDBEE_TEST_RUFF)("with a real Ruff", () => {
  it.each([
    "cyclomaticComplexity",
    "readabilityComplexity",
    "structuralSecurity",
  ] as const)("lets a commit repair broken syntax: %s", async (id) => {
    const before = "def f(:\n    return 1\n";
    const after = "def f():\n    return 1\n";
    expect(await findings(id, { before, after, added: [1] })).toEqual([]);
  });

  it("does not blame a repair for a problem it did not touch", async () => {
    const before = "def f(:\n    return 1\n\n\neval('1')\n";
    const after = "def f():\n    return 1\n\n\neval('1')\n";
    expect(
      await findings("structuralSecurity", { before, after, added: [1] }),
    ).toEqual(["old S307 5"]);
  });

  it("stays incomplete when a repaired function is over the limit", async () => {
    const body = "    if a:\n        if a:\n            return 1\n";
    await expect(
      findings("cyclomaticComplexity", {
        before: `def f(a:\n${body}`,
        after: `def f(a):\n${body}`,
        added: [1],
      }),
    ).rejects.toMatchObject({
      code: "PYTHON_PARSE_INCOMPLETE",
      path: "app.py",
      message: expect.stringContaining(
        "earlier version has invalid syntax",
      ) as unknown,
    });
  });
});
