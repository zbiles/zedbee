import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";

vi.mock("../../../../src/features/python/domain/engine.js", () => ({
  analyzePythonSnapshot: async ({
    files,
  }: {
    files: { path: string; text: string; policy: { checks: string[] } }[];
  }) => ({
    files: files.map((file) => ({
      path: file.path,
      diagnostics: [],
      ...(file.policy.checks.includes("formatting")
        ? { formattedText: file.text }
        : {}),
    })),
  }),
}));
import { createPythonAnalysis } from "../../../../src/features/python/domain/session.js";

it("reports each Python check's own selected paths on the applicable snapshots", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "py-cov-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const baseline = join(root, "baseline");
  const target = join(root, "target");
  await Promise.all([mkdir(baseline), mkdir(target)]);
  for (const [dir, files] of [
    [baseline, ["old.py", "project.py", "lint.py"]],
    [target, ["new.py", "project.py", "lint.py"]],
  ] as const)
    for (const file of files) await writeFile(join(dir, file), "x = 1\n");
  const changes = new Map([
    [
      "new.py",
      {
        path: "new.py",
        previousPath: "old.py",
        status: "renamed",
        addedRanges: [],
      },
    ],
    ["project.py", { path: "project.py", status: "modified", addedRanges: [] }],
    ["lint.py", { path: "lint.py", status: "modified", addedRanges: [] }],
  ]);
  const context = {
    baseComparison: true,
    snapshots: { baselineDir: baseline, targetDir: target },
    changeSet: { files: changes },
    target: { id: "Python (managed)" },
    signal: new AbortController().signal,
    policyForFile: (id: string, path: string) => ({
      severity:
        (id === "lint" && path === "project.py") ||
        (id === "formatting" && path === "lint.py")
          ? "off"
          : "error",
      engine: path === "project.py" ? "project" : "managed",
      max: 20,
    }),
  } as unknown as CheckRunContext;
  const run = createPythonAnalysis({
    status: "available",
    executable: "/unused",
    parser: "/unused",
    cleanup: async () => {},
  });
  expect((await run("formatting", context)).coverageEvidence).toEqual({
    kind: "selected",
    paths: ["new.py"],
    total: 1,
  });
  expect((await run("lint", context)).coverageEvidence).toEqual({
    kind: "selected",
    paths: ["lint.py", "new.py", "old.py"],
    total: 3,
  });
  expect((await run("structuralSecurity", context)).coverageEvidence).toEqual({
    kind: "selected",
    paths: ["lint.py", "new.py", "old.py", "project.py"],
    total: 4,
  });
});
