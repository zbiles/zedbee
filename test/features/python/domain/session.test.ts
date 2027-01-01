import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createPythonAnalysis } from "../../../../src/features/python/domain/session.js";
import { changeSetFromMap } from "../../../../src/core/git/change-set.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";

vi.mock("../../../../src/features/python/domain/engine.js", () => ({
  analyzePythonSnapshot: vi.fn(
    async (input: { files: { path: string; text: string }[] }) => ({
      files: input.files.map((file) => ({
        path: file.path,
        diagnostics: file.text.includes("import x")
          ? [
              {
                check: "lint",
                ruleId: "F401",
                message: "Unused import.",
                line: 1,
                endLine: 1,
                column: 1,
                endColumn: 7,
              },
            ]
          : [],
      })),
    }),
  ),
}));

it("analyzes staged snapshot text and reports a new Python finding", async () => {
  const root = await mkdtemp(join(tmpdir(), "python-session-test-"));
  try {
    const baseline = join(root, "before");
    const target = join(root, "after");
    await mkdir(baseline);
    await mkdir(target);
    await writeFile(join(baseline, "app.py"), "");
    await writeFile(join(target, "app.py"), "import x\n");
    const changeSet = changeSetFromMap(
      new Map([
        [
          "app.py",
          {
            path: "app.py",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
      false,
    );
    const context = {
      snapshots: { baselineDir: baseline, targetDir: target },
      changeSet,
      target: { id: "python", kind: "repository", relativeRoot: "." },
      signal: new AbortController().signal,
      policyForFile: () => ({
        severity: "error",
        max: 10,
        blockWorsening: true,
      }),
    } as unknown as CheckRunContext;
    const run = createPythonAnalysis({
      status: "available",
      executable: "/verified/ruff",
      parser: "data:text/javascript,",
      cleanup: async () => {},
    });
    const result = await run("lint", context);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.attribution.staged).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not request baseline formatting when staged code fixes invalid syntax", async () => {
  const { analyzePythonSnapshot } =
    await import("../../../../src/features/python/domain/engine.js");
  vi.mocked(analyzePythonSnapshot).mockClear();
  const root = await mkdtemp(join(tmpdir(), "python-format-test-"));
  try {
    const baseline = join(root, "before");
    const target = join(root, "after");
    await mkdir(baseline);
    await mkdir(target);
    await writeFile(join(baseline, "app.py"), "invalid (\n");
    await writeFile(join(target, "app.py"), "pass\n");
    const changeSet = changeSetFromMap(
      new Map([
        [
          "app.py",
          {
            path: "app.py",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
      false,
    );
    const context = {
      snapshots: { baselineDir: baseline, targetDir: target },
      changeSet,
      target: { id: "python", kind: "repository", relativeRoot: "." },
      signal: new AbortController().signal,
      policyForFile: (id: string) => ({
        severity: id === "formatting" ? "error" : "off",
        max: 10,
        blockWorsening: false,
      }),
    } as unknown as CheckRunContext;
    const run = createPythonAnalysis({
      status: "available",
      executable: "/verified/ruff",
      parser: "data:text/javascript,",
      cleanup: async () => {},
    });
    const result = await run("formatting", context);
    expect(result.status).toBe("completed");
    expect(analyzePythonSnapshot).toHaveBeenCalledTimes(1);
    expect(
      vi.mocked(analyzePythonSnapshot).mock.calls[0]![0].files[0]!.text,
    ).toBe("pass\n");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("blocks crossing the complexity limit even when worsening is disabled", async () => {
  const { analyzePythonSnapshot } =
    await import("../../../../src/features/python/domain/engine.js");
  vi.mocked(analyzePythonSnapshot).mockImplementation(async (input) => ({
    files: input.files.map((file) => ({
      path: file.path,
      diagnostics: [
        {
          check: "complexity" as const,
          ruleId: "C901",
          message: "Complexity metric.",
          line: 1,
          endLine: 2,
          column: 1,
          endColumn: 1,
          metric: file.text.includes("new") ? 11 : 10,
          entity: { name: "f", identity: "f#1", startLine: 1, endLine: 2 },
        },
      ],
    })),
  }));
  const root = await mkdtemp(join(tmpdir(), "python-metric-test-"));
  try {
    const baseline = join(root, "before");
    const target = join(root, "after");
    await mkdir(baseline);
    await mkdir(target);
    await writeFile(join(baseline, "app.py"), "old\n");
    await writeFile(join(target, "app.py"), "new\n");
    const changeSet = changeSetFromMap(
      new Map([
        [
          "app.py",
          {
            path: "app.py",
            status: "modified",
            addedRanges: [{ start: 1, end: 1 }],
          },
        ],
      ]),
      false,
    );
    const context = {
      snapshots: { baselineDir: baseline, targetDir: target },
      changeSet,
      target: { id: "Python (managed)", kind: "repository", relativeRoot: "." },
      signal: new AbortController().signal,
      policyForFile: (id: string) => ({
        severity: id === "cyclomaticComplexity" ? "error" : "off",
        max: 10,
        blockWorsening: false,
      }),
    } as unknown as CheckRunContext;
    const run = createPythonAnalysis({
      status: "available",
      executable: "/verified/ruff",
      parser: "data:text/javascript,",
      cleanup: async () => {},
    });
    const result = await run("cyclomaticComplexity", context);
    expect(result.findings[0]?.attribution.staged).toBe(true);
    expect(result.findings[0]?.message).toBe(
      "Cyclomatic complexity of 'f' is 11; the configured limit is 10.",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
    vi.mocked(analyzePythonSnapshot).mockReset();
  }
});

it("applies per-file check exclusions independently in the shared batch", async () => {
  const { analyzePythonSnapshot } =
    await import("../../../../src/features/python/domain/engine.js");
  vi.mocked(analyzePythonSnapshot).mockImplementation(async (input) => ({
    files: input.files.map((file) => ({ path: file.path, diagnostics: [] })),
  }));
  const root = await mkdtemp(join(tmpdir(), "python-policy-test-"));
  try {
    const baseline = join(root, "before");
    const target = join(root, "after");
    await mkdir(baseline);
    await mkdir(target);
    for (const path of ["one.py", "two.py"]) {
      await writeFile(join(baseline, path), "pass\n");
      await writeFile(join(target, path), "pass\n");
    }
    const changeSet = changeSetFromMap(
      new Map(
        ["one.py", "two.py"].map((path) => [
          path,
          {
            path,
            status: "modified" as const,
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      ),
      false,
    );
    const context = {
      snapshots: { baselineDir: baseline, targetDir: target },
      changeSet,
      target: { id: "Python (managed)", kind: "repository", relativeRoot: "." },
      signal: new AbortController().signal,
      policyForFile: (id: string, path: string) => ({
        severity: id === "lint" && path === "one.py" ? "off" : "error",
        engine: "managed",
        max: 10,
        blockWorsening: true,
      }),
    } as unknown as CheckRunContext;
    const run = createPythonAnalysis({
      status: "available",
      executable: "/verified/ruff",
      parser: "data:text/javascript,",
      cleanup: async () => {},
    });
    await Promise.all([
      run("lint", context),
      run("structuralSecurity", context),
    ]);
    const targetCall = vi
      .mocked(analyzePythonSnapshot)
      .mock.calls.map((call) => call[0])
      .find((call) =>
        call.files.some(
          (file) =>
            file.path === "one.py" &&
            file.policy?.checks?.includes("formatting"),
        ),
      )!;
    expect(
      targetCall.files.find((file) => file.path === "one.py")?.policy?.checks,
    ).not.toContain("lint");
    expect(
      targetCall.files.find((file) => file.path === "one.py")?.policy?.checks,
    ).toContain("security");
    expect(
      targetCall.files.find((file) => file.path === "two.py")?.policy?.checks,
    ).toContain("lint");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects oversized selections before reading snapshot files", async () => {
  const changes = new Map(
    Array.from({ length: 1001 }, (_, index) => {
      const path = `file${index}.py`;
      return [
        path,
        { path, status: "added" as const, addedRanges: [{ start: 1, end: 1 }] },
      ] as const;
    }),
  );
  const context = {
    snapshots: { baselineDir: "/missing", targetDir: "/missing" },
    changeSet: changeSetFromMap(changes, false),
    target: { id: "Python (managed)", kind: "repository", relativeRoot: "." },
    signal: new AbortController().signal,
    policyForFile: () => ({
      severity: "error",
      engine: "managed",
      max: 10,
      blockWorsening: true,
    }),
  } as unknown as CheckRunContext;
  const run = createPythonAnalysis({
    status: "available",
    executable: "/verified/ruff",
    parser: "data:text/javascript,",
    cleanup: async () => {},
  });
  await expect(run("lint", context)).rejects.toMatchObject({
    code: "PYTHON_SOURCE_LIMIT",
  });
});

it("names a new file that is not UTF-8", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "python-latin1-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, "app.py"),
    Buffer.from("x = '\u00e9'\n", "latin1"),
  );
  const context = {
    snapshots: { baselineDir: root, targetDir: root },
    changeSet: changeSetFromMap(
      new Map([
        ["app.py", { path: "app.py", status: "added", addedRanges: [] }],
      ]),
      false,
    ),
    target: { id: "Python (managed)", kind: "repository", relativeRoot: "." },
    signal: new AbortController().signal,
    policyForFile: () => ({ severity: "error", engine: "managed" }),
  } as unknown as CheckRunContext;
  const run = createPythonAnalysis({
    status: "available",
    executable: "/verified/ruff",
    parser: "data:text/javascript,",
    cleanup: async () => {},
  });
  await expect(run("lint", context)).rejects.toMatchObject({
    code: "PYTHON_SOURCE_INVALID_UTF8",
    path: "app.py",
  });
});
