import { expect, it, vi } from "vitest";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-engine/data/runner/executor.js";
import {
  compilerChecks,
  createSeparateCompilerWorkspaces,
} from "../../../helpers/separate-compiler-workspaces.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";

it("does not prepare or open an analyzer session when every check is disabled", async () => {
  const repo = await createGitRepository();
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      checks: Object.fromEntries(CHECK_IDS.map((id) => [id, "off"])),
    }),
  );
  await repo.write("README.md", "hello\n");
  await repo.commitAll("baseline");
  await repo.git(["rm", "README.md"]);
  const prepare = vi.fn();
  const openSession = vi.fn(async () => {
    throw new Error("No workers should open");
  });
  const report = await runScan({
    repositoryRoot: repo.root,
    cache: false,
    executor: { prepare, openSession, close: async () => {} },
  });
  expect(report.outcome).toBe("pass");
  expect(report.changedFileCount).toBe(1);
  expect(prepare).not.toHaveBeenCalled();
  expect(openSession).not.toHaveBeenCalled();
});

it("keeps a recommended Markdown removal worker-free", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"no-work","private":true}\n');
  await repo.write(
    "tsconfig.json",
    '{"compilerOptions":{"types":[]},"include":["src"]}\n',
  );
  await repo.write("src/value.ts", "export const value = 1;\n");
  await repo.write("README.md", "hello\n");
  await repo.commitAll("baseline");
  await repo.git(["rm", "README.md"]);
  const openSession = vi.fn(async () => {
    throw new Error("No workers should open");
  });
  const report = await runScan({
    repositoryRoot: repo.root,
    cache: false,
    executor: { openSession, close: async () => {} },
  });
  expect(report.outcome, JSON.stringify(report)).toBe("pass");
  expect(report.changedFileCount).toBe(1);
  expect(openSession).not.toHaveBeenCalled();
  expect(report.checks.every((check) => check.status === "skipped")).toBe(true);
});

it("captures only changed text for an ignore edit plus Markdown removal", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"bounded-secrets","private":true}');
  await repo.write(
    "tsconfig.json",
    '{"compilerOptions":{"types":[]},"include":["src"]}',
  );
  await repo.write("src/untouched.ts", "export const untouched = 1;\n");
  await repo.write(".gitignore", "node_modules/\n");
  await repo.write("README.md", "A document.\n");
  await repo.commitAll("baseline");
  await repo.write(".gitignore", "node_modules/\n.cache/\n");
  await repo.git(["rm", "--cached", "README.md"]);
  await repo.git(["add", ".gitignore"]);
  const local = createLocalAnalyzerExecutor();
  let selected: readonly { snapshotRoot: string; paths: readonly string[] }[] =
    [];
  const jobs: string[] = [];
  try {
    const report = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      executor: {
        openSession: async (options) => {
          selected = options?.sourceSelections ?? [];
          return local.openSession(options);
        },
        close: () => local.close(),
      },
      onEvent: (event) => {
        if (event.type === "check-running") jobs.push(event.checkId);
      },
    });
    expect(report.outcome).toBe("pass");
    expect(jobs).toEqual(["secrets"]);
    expect(selected.map((selection) => selection.paths)).toEqual([
      [".gitignore"],
      [".gitignore"],
    ]);
  } finally {
    await local.close();
  }
});

it("scans multiple Markdown files alongside formatting with a partial source capture", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"mixed-text","private":true}');
  await repo.write(
    "tsconfig.json",
    '{"compilerOptions":{"types":[]},"include":["src"]}',
  );
  await repo.write("src/untouched.ts", "export const untouched = 1;\n");
  await repo.write("one.md", "First.\n");
  await repo.write("two.md", "Second.\n");
  await repo.commitAll("baseline");
  await repo.write("one.md", "First edit.\n");
  await repo.write("two.md", "Second edit.\n");
  await repo.git(["add", "one.md", "two.md"]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(report.outcome, JSON.stringify(report)).toBe("pass");
  expect(
    report.checks.find((check) => check.checkId === "secrets")?.status,
  ).toBe("completed");
});

it("runs only secrets for API source, metadata and docs with missing sibling dependencies", async () => {
  const repo = await createSeparateCompilerWorkspaces();
  await repo.write("api/app.py", "value = 1\n");
  await repo.write("api/pyproject.toml", '[project]\nname = "fixture"\n');
  await repo.write("api/requirements.txt", "fixture==1.0.0\n");
  await repo.write("api/README.md", "API notes.\n");
  expect((await repo.git(["add", "api"])).exitCode).toBe(0);

  const jobs: string[] = [];
  const report = await runScan({
    repositoryRoot: repo.root,
    cache: false,
    onEvent(event) {
      if (event.type === "check-running") jobs.push(event.checkId);
    },
  });
  expect(report.outcome, JSON.stringify(report)).toBe("pass");
  expect(jobs).toEqual(["secrets"]);
  expect(report.checks).toEqual(
    expect.arrayContaining(
      ["lint", "types"].map((checkId) =>
        expect.objectContaining({ checkId, status: "skipped" }),
      ),
    ),
  );
});

it("skips managed compilers for Python and OpenAPI edits with missing sibling dependencies", async () => {
  const paths = Array.from(
    { length: 5 },
    (_, index) => `api/module${index}.py`,
  );
  const spec = "docs/openapi.yaml";
  const repo = await createSeparateCompilerWorkspaces(
    Object.fromEntries([
      ...paths.map((path) => [path, "value = 1\n"]),
      [spec, "openapi: 3.1.0\n"],
    ]),
  );
  for (const path of paths) await repo.write(path, "value = 2\n");
  await repo.write(spec, "openapi: 3.1.1\n");
  expect((await repo.git(["add", ...paths, spec])).exitCode).toBe(0);

  const jobs: string[] = [];
  const report = await runScan({
    repositoryRoot: repo.root,
    cache: false,
    onEvent(event) {
      if (event.type === "check-running") jobs.push(event.checkId);
    },
  });
  expect(report.exitCode, JSON.stringify(report)).toBe(0);
  expect(report.changedFileCount).toBe(6);
  expect(jobs).toEqual(["secrets"]);
  for (const checkId of ["lint", "types"]) {
    expect(report.checks).toContainEqual(
      expect.objectContaining({ checkId, status: "skipped" }),
    );
  }
});

it("keeps YAML formatting active for a modified OpenAPI document", async () => {
  const path = "docs/openapi.yaml";
  const repo = await createSeparateCompilerWorkspaces({
    ".zedbeerc.jsonc": JSON.stringify({
      schemaVersion: 2,
      checks: { ...compilerChecks, formatting: "error" },
    }),
    [path]: "openapi: 3.1.0\ninfo:\n  title: Example\n",
  });
  await repo.write(path, "openapi: 3.1.0\ninfo:  {title: Example}\n");
  expect((await repo.git(["add", path])).exitCode).toBe(0);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(report.exitCode).toBe(1);
  expect(report.summary.findings).toContainEqual(
    expect.objectContaining({
      check: "formatting",
      location: expect.objectContaining({ file: path }),
    }),
  );
  for (const checkId of ["lint", "types"]) {
    expect(report.checks).toContainEqual(
      expect.objectContaining({ checkId, status: "skipped" }),
    );
  }
});

it("skips lint in an unchanged workspace even when it imports a changed sibling", async () => {
  const repo = await createGitRepository();
  await repo.write(
    "package.json",
    JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [id, id === "lint" ? "error" : "off"]),
      ),
    }),
  );
  for (const name of ["web", "extension"]) {
    await repo.write(
      `packages/${name}/package.json`,
      JSON.stringify({ name, private: true }),
    );
    await repo.write(
      `packages/${name}/tsconfig.json`,
      JSON.stringify({ compilerOptions: { types: [] }, include: ["src"] }),
    );
  }
  await repo.write("packages/web/src/index.ts", "export const value = 1;\n");
  await repo.write(
    "packages/extension/src/index.ts",
    'import { value } from "../../web/src/index"; export { value };\n',
  );
  await repo.commitAll("baseline");
  await repo.write("packages/web/src/index.ts", "export const value = 2;\n");
  await repo.git(["add", "packages/web/src/index.ts"]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(report.checks).toContainEqual(
    expect.objectContaining({
      checkId: "lint",
      target: "packages/extension",
      status: "skipped",
    }),
  );
});

it("keeps compiler coverage for a changed shared TypeScript config", async () => {
  const repo = await createSeparateCompilerWorkspaces({
    "tsconfig.shared.json": JSON.stringify({
      compilerOptions: { strict: true },
    }),
    "extension/tsconfig.json": JSON.stringify({
      extends: "../tsconfig.shared.json",
      compilerOptions: {
        types: [],
        module: "ESNext",
        moduleResolution: "Bundler",
      },
      include: ["src"],
    }),
  });
  await repo.write(
    "tsconfig.shared.json",
    JSON.stringify({ compilerOptions: { strict: false } }),
  );
  await repo.git(["add", "tsconfig.shared.json"]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(
    report.checks.some(
      (check) =>
        check.checkId === "types" &&
        check.target === "extension" &&
        check.status !== "skipped",
    ),
  ).toBe(true);
});

it("skips unrelated locked workspaces for an actual committed mixed change", async () => {
  const repo = await createSeparateCompilerWorkspaces({
    "web/style.css": "body { color: red; }\n",
  });
  const baseRef = (await repo.git(["rev-parse", "HEAD"])).stdout.trim();
  await repo.write("web/style.css", "body { color: blue; }\n");
  await repo.write("web/src/index.ts", "export const value = 2;\n");
  await repo.commitAll("mixed asset and source change");
  const report = await runScan({
    repositoryRoot: repo.root,
    baseRef,
    cache: false,
  });
  expect(report.changedFileCount).toBe(2);
  expect(
    report.checks.filter(
      (check) =>
        ["lint", "types"].includes(check.checkId) &&
        ["extension", "e2e"].includes(check.target ?? "") &&
        check.status !== "skipped",
    ),
  ).toHaveLength(0);
});
