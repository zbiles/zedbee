import { expect, it, vi } from "vitest";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";

vi.mock("../../../../src/features/python/domain/installation.js", () => ({
  discoverPythonInstallation: async () => ({
    status: "available",
    executable: "/verified/ruff",
    parser: "data:text/javascript,",
    cleanup: async () => {},
  }),
}));

vi.mock("../../../../src/features/python/domain/engine.js", () => ({
  analyzePythonSnapshot: async (input: { files: { path: string }[] }) => ({
    files: input.files.map((file) => ({ path: file.path, diagnostics: [] })),
  }),
}));

it("captures only changed Python text for secrets when Python checks run", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"python-capture","private":true}');
  await repo.write("src/untouched.ts", "export const value = 1;\n");
  await repo.write("app.py", "value = 1\n");
  await repo.commitAll("baseline");
  await repo.write("app.py", "value = 2\n");
  await repo.git(["add", "app.py"]);
  const local = createLocalAnalyzerExecutor();
  let selected: readonly { paths: readonly string[] }[] = [];
  try {
    await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor: {
        openSession: async (options) => {
          selected = options?.sourceSelections ?? [];
          return local.openSession(options);
        },
        close: () => local.close(),
      },
    });
    expect(selected.map((selection) => selection.paths)).toEqual([
      ["app.py"],
      ["app.py"],
    ]);
  } finally {
    await local.close();
  }
});

it("does not open JavaScript workers for Python-only analysis", async () => {
  const repo = await createGitRepository();
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "fast",
      checks: { secrets: "off", formatting: "off", lint: "error" },
    }),
  );
  await repo.write("app.py", "value = 1\n");
  await repo.commitAll("baseline");
  await repo.write("app.py", "value = 2\n");
  await repo.git(["add", "app.py"]);
  const openSession = vi.fn(async () => {
    throw new Error("unexpected worker");
  });
  const report = await runScan({
    repositoryRoot: repo.root,
    cache: false,
    executor: { openSession, close: async () => {} },
  });
  expect(openSession).not.toHaveBeenCalled();
  expect(
    report.checks.some(
      (check) => check.checkId === "lint" && check.status === "completed",
    ),
  ).toBe(true);
});

it("does not report vacant native checks for a Python and Markdown change", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"python-mixed","private":true}');
  await repo.write("app.py", "value = 1\n");
  await repo.write("README.md", "Before.\n");
  await repo.commitAll("baseline");
  await repo.write("app.py", "value = 2\n");
  await repo.write("README.md", "After.\n");
  await repo.git(["add", "app.py", "README.md"]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  for (const id of [
    "lint",
    "structuralSecurity",
    "cyclomaticComplexity",
    "readabilityComplexity",
  ]) {
    expect(
      report.checks.filter(
        (check) => check.checkId === id && check.status === "skipped",
      ),
    ).toEqual([]);
    expect(
      report.checks.some(
        (check) =>
          check.checkId === id &&
          check.target === "Python (managed)" &&
          check.status === "completed",
      ),
    ).toBe(true);
  }
});
