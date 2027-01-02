import { existsSync } from "node:fs";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createGitRepository } from "../helpers/git-repository.js";
import { runScan } from "#src/features/scan/domain/run-scan.js";
import { CHECK_IDS } from "#src/core/catalog/check-ids.js";
import { persistProjectEslintTrust } from "#src/features/lint/data/project/trust.js";

async function fixture(
  config = "export default [{rules:{'no-undef':'warn'}}];",
  trust = true,
) {
  const repo = await createGitRepository("swarm-project-eslint-");
  await repo.write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      devDependencies: { eslint: "9.39.5" },
    }),
  );
  await repo.write(
    "package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { devDependencies: { eslint: "9.39.5" } },
        "node_modules/eslint": { version: "9.39.5" },
      },
    }),
  );
  await repo.write(".gitignore", "node_modules/\n");
  const checks = Object.fromEntries(
    CHECK_IDS.filter(
      (id) => !["reactCorrectness", "reactAccessibility"].includes(id),
    ).map((id) => [
      id,
      id === "lint" ? { engine: "project", severity: "error" } : "off",
    ]),
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({ schemaVersion: 2, profile: "recommended", checks }),
  );
  await repo.write("eslint.config.mjs", config);
  await repo.write("app.js", "export const value=1;\n");
  await repo.commitAll("baseline");
  await mkdir(join(repo.root, "node_modules"));
  await symlink(
    fileURLToPath(new URL("../../node_modules/eslint", import.meta.url)),
    join(repo.root, "node_modules/eslint"),
  );
  if (trust) await persistProjectEslintTrust(repo.root, ".", "execute");
  return repo;
}

const scan = async (repo: { root: string }) =>
  runScan({ repositoryRoot: repo.root, cache: false, timeout: "30s" });

it("uses native rule warnings and staged source despite unstaged edits", async () => {
  const repo = await fixture();
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "app.js"]);
  await repo.write("app.js", "export const clean=1;\n");
  const report = await scan(repo);
  expect(report.outcome).toBe("pass");
  expect(report.summary.warnings).toBe(1);
  expect(report.summary.findings[0]).toMatchObject({
    rule: "no-undef",
    severity: "warning",
    message: "Project ESLint reported a diagnostic.",
  });
  expect(
    report.checks.find((c) => c.checkId === "lint")?.eslintAnalysis,
  ).toMatchObject({ version: "9.39.5", checkedFiles: 1 });
});

it("fails visibly without project trust", async () => {
  const repo = await fixture(undefined, false);
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "."]);
  const report = await scan(repo);
  expect(report.outcome).toBe("incomplete");
  expect(report.checks.find((c) => c.checkId === "lint")?.error?.code).toBe(
    "PROJECT_ESLINT_TRUST_REQUIRED",
  );
});

it("blames the earlier configuration when a commit removes a plugin", async () => {
  const repo = await fixture(
    "import plugin from 'removed-plugin'; export default [{plugins:{plugin},rules:{'no-undef':'warn'}}];",
  );
  await repo.write(
    "eslint.config.mjs",
    "export default [{rules:{'no-undef':'warn'}}];",
  );
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "."]);
  const report = await scan(repo);
  expect(report.outcome).toBe("incomplete");
  expect(
    report.checks.find((c) => c.checkId === "lint")?.error?.message,
  ).toContain("from before this change");
});

it("runs for Markdown changes that affect a local plugin", async () => {
  const repo = await fixture(
    "import {readFileSync} from 'node:fs'; const blocked=readFileSync(new URL('./policy.md',import.meta.url),'utf8').trim()==='blocked'; export default [{plugins:{local:{rules:{policy:{create(c){return {Program(n){if(blocked)c.report({node:n,message:'Policy violation'});}};}}}}},rules:{'local/policy':'error'}}];",
  );
  await repo.write("policy.md", "allowed");
  await repo.commitAll("plugin data");
  await repo.write("policy.md", "blocked");
  await repo.git(["add", "policy.md"]);
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("blocked");
  expect(report.summary.findings[0]?.rule).toBe("local/policy");
});

it("reports ignored-all coverage as skipped", async () => {
  const repo = await fixture("export default [{ignores:['**/*.{js,mjs}']}];");
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "app.js"]);
  const report = await scan(repo);
  expect(report.outcome).toBe("pass");
  expect(report.checks.find((c) => c.checkId === "lint")).toMatchObject({
    status: "skipped",
    eslintAnalysis: { checkedFiles: 0, ignoredFiles: 1 },
  });
});

it("blocks a syntax error where it is", async () => {
  const repo = await fixture();
  await repo.write("app.js", "export const value = 1;\nexport const = ;\n");
  await repo.git(["add", "app.js"]);
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("blocked");
  expect(report.summary.findings).toMatchObject([
    {
      rule: "eslint/parsing-error",
      message: "The source could not be parsed.",
      location: { file: "app.js", startLine: 2 },
    },
  ]);
});

it("accepts the repair of a syntax error that leaves a warning", async () => {
  const repo = await fixture();
  await repo.write("app.js", "export const = ;\n");
  await repo.commitAll("broken");
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "app.js"]);
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("pass");
  expect(report.summary.warnings).toBe(1);
});

it("stays incomplete when the parser cannot use the configuration", async () => {
  const repo = await fixture(
    "export default [{languageOptions:{parser:{parse(){throw new Error('PRIVATE setup');}}}}];",
  );
  await repo.write("app.js", "export const value = 2;\n");
  await repo.git(["add", "app.js"]);
  const report = await scan(repo);
  expect(report.outcome).toBe("incomplete");
  expect(JSON.stringify(report)).not.toContain("PRIVATE");
});

it("does not run the last commit's broken configuration for clean code", async () => {
  const repo = await fixture("throw new Error('broken');");
  await repo.write("eslint.config.mjs", "export default [];");
  await repo.git(["add", "eslint.config.mjs"]);
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("pass");
  expect(
    report.checks.find((c) => c.checkId === "lint")?.eslintAnalysis,
  ).toMatchObject({ baseline: "compared" });
});

it("accepts a configuration change beside very many old problems", async () => {
  const repo = await fixture();
  await repo.write("old.js", "missing();\n".repeat(8_000));
  await repo.commitAll("old problems");
  await repo.write(
    "eslint.config.mjs",
    "export default [{rules:{'no-undef':'warn','no-var':'error'}}];",
  );
  await repo.git(["add", "eslint.config.mjs"]);
  const report = await scan(repo);
  expect(
    report.checks.find((c) => c.checkId === "lint")?.error,
  ).toBeUndefined();
  expect(report.outcome).toBe("pass");
  expect(report.summary.warnings).toBe(0);
});

it("lints only the old files that could explain a problem", async () => {
  const repo = await fixture("export default [];");
  const log = join(repo.root, "node_modules/linted.log");
  await repo.write(
    "eslint.config.mjs",
    `import { appendFileSync } from "node:fs";
import { basename } from "node:path";
const log = (context) => {
  appendFileSync(${JSON.stringify(log)}, basename(context.filename) + "\\n");
  return {};
};
export default [
  { ignores: ["eslint.config.mjs"] },
  { plugins: { local: { rules: { log: { create: log } } } },
    rules: { "local/log": "error", "no-undef": "warn" } },
];`,
  );
  await repo.write("clean.js", "export const clean = 1;\n");
  await repo.write("old.js", "missing();\n");
  await repo.write("before.js", "export const moved = 1;\n");
  await repo.commitAll("old problem");
  await repo.write("app.js", "export const value = 2;\n");
  await repo.git(["mv", "before.js", "after.js"]);
  await repo.write("notes.md", "Makes the whole project be linted.\n");
  await repo.git(["add", "."]);
  await writeFile(log, "");
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("pass");
  expect(report.summary.warnings).toBe(0);
  const linted = (await readFile(log, "utf8")).trim().split("\n").sort();
  expect(linted).toEqual(
    ["after.js", "app.js", "clean.js", "old.js"] // the new version
      .concat(["app.js", "before.js", "old.js"]) // the old version
      .sort(),
  );
});

it("introduces a new flat configuration without requiring it in HEAD", async () => {
  const repo = await fixture();
  await repo.git(["rm", "eslint.config.mjs"]);
  await repo.commitAll("before adoption");
  await repo.write(
    "eslint.config.mjs",
    "export default [{rules:{'no-undef':'error'}}];",
  );
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "."]);
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("blocked");
  expect(
    report.checks.find((c) => c.checkId === "lint")?.eslintAnalysis?.baseline,
  ).toBe("new-coverage");
});

it("reports newly enabled project coverage when a flat config already exists", async () => {
  const repo = await fixture("export default [{rules:{'no-undef':'error'}}];");
  const config = JSON.parse(await repo.read(".zedbeerc.jsonc"));
  config.checks.lint = { engine: "managed", severity: "error" };
  await repo.write(".zedbeerc.jsonc", JSON.stringify(config));
  await repo.write("app.js", "missing();\n");
  await repo.commitAll("before project activation");
  config.checks.lint.engine = "project";
  await repo.write(".zedbeerc.jsonc", JSON.stringify(config));
  await repo.git(["add", ".zedbeerc.jsonc"]);
  const report = await scan(repo);
  expect(report.outcome).toBe("blocked");
  expect(
    report.checks.find((c) => c.checkId === "lint")?.eslintAnalysis?.baseline,
  ).toBe("new-coverage");
});

it("explains full-message redaction when separate permission is absent", async () => {
  const repo = await fixture();
  const config = JSON.parse(await repo.read(".zedbeerc.jsonc"));
  config.reporting = { projectEslintMessages: "full" };
  await repo.write(".zedbeerc.jsonc", JSON.stringify(config));
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "."]);
  const report = await scan(repo);
  expect(
    report.checks.find((c) => c.checkId === "lint")?.eslintAnalysis,
  ).toMatchObject({
    messages: "redacted",
    messageNotice: "permission-required",
  });
  const { renderText } =
    await import("#src/features/scan/domain/report/formats/text.js");
  expect(renderText(report, { width: 80, color: false })).toContain(
    "Full project ESLint messages were requested",
  );
});

it("reports files excluded by Swarm separately from ESLint ignores", async () => {
  const repo = await fixture();
  const config = JSON.parse(await repo.read(".zedbeerc.jsonc"));
  config.exclusions = [
    { files: ["app.js"], checks: ["lint"], reason: "Generated fixture" },
  ];
  await repo.write(".zedbeerc.jsonc", JSON.stringify(config));
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "."]);
  const report = await scan(repo);
  expect(report.outcome).toBe("pass");
  expect(
    report.checks.find((c) => c.checkId === "lint")?.eslintAnalysis,
  ).toMatchObject({ excludedFiles: 1, checkedFiles: 1 });
});

it("runs project rules for deletion-only data changes", async () => {
  const repo = await fixture(
    "import {existsSync} from 'node:fs';const missing=!existsSync(new URL('./policy.md',import.meta.url));export default [{plugins:{local:{rules:{policy:{create(c){return {Program(n){if(missing)c.report({node:n,message:'Missing policy'});}};}}}}},rules:{'local/policy':'error'}}];",
  );
  await repo.write("policy.md", "present");
  await repo.commitAll("baseline data");
  await repo.git(["rm", "policy.md"]);
  const report = await scan(repo);
  expect(report.outcome).toBe("blocked");
  expect(report.summary.findings.some((f) => f.rule === "local/policy")).toBe(
    true,
  );
});

it("bypasses persistent result caches for project engines", async () => {
  const repo = await fixture();
  await repo.write("app.js", "missing();\n");
  await repo.git(["add", "app.js"]);
  let reads = 0,
    writes = 0;
  const cache = {
    get: async () => {
      reads++;
      return undefined;
    },
    set: async () => {
      writes++;
    },
  };
  const first = await runScan({ repositoryRoot: repo.root, cache });
  expect(first.summary.warnings).toBe(1);
  await repo.write(
    "eslint.config.mjs",
    "export default [{rules:{'no-undef':'error'}}];",
  );
  await repo.git(["add", "eslint.config.mjs"]);
  const second = await runScan({ repositoryRoot: repo.root, cache });
  expect(second.outcome).toBe("blocked");
  expect(reads).toBe(0);
  expect(writes).toBe(0);
});

it("pairs existing project lint debt when a file moves between trusted workspaces", async () => {
  const repo = await createGitRepository("swarm-project-eslint-move-");
  const deps = { eslint: "9.39.5" };
  await repo.write(".gitignore", "node_modules/\n");
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "fast",
      checks: {
        lint: { engine: "project", severity: "error" },
        formatting: "off",
        types: "off",
      },
    }),
  );
  await repo.write(
    "package.json",
    JSON.stringify({ name: "root", private: true, workspaces: ["a", "b"] }),
  );
  await repo.write(
    "package-lock.json",
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { workspaces: ["a", "b"] },
        a: { devDependencies: deps },
        b: { devDependencies: deps },
        "a/node_modules/eslint": { version: "9.39.5" },
        "b/node_modules/eslint": { version: "9.39.5" },
      },
    }),
  );
  for (const name of ["a", "b"]) {
    await repo.write(
      `${name}/package.json`,
      JSON.stringify({
        name,
        private: true,
        type: "module",
        devDependencies: deps,
      }),
    );
    await repo.write(
      `${name}/package-lock.json`,
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          "": { devDependencies: deps },
          "node_modules/eslint": { version: "9.39.5" },
        },
      }),
    );
    await repo.write(
      `${name}/eslint.config.mjs`,
      'export default [{rules:{"no-undef":"error"}}];\n',
    );
    await repo.write(`${name}/other.js`, "export const n=1;\n");
    await mkdir(join(repo.root, name, "node_modules"));
    await symlink(
      fileURLToPath(new URL("../../node_modules/eslint", import.meta.url)),
      join(repo.root, name, "node_modules/eslint"),
    );
    await persistProjectEslintTrust(repo.root, name, "execute");
  }
  await repo.write("a/moved.js", "missing();\n");
  await repo.commitAll("baseline");
  await repo.git(["mv", "a/moved.js", "b/moved.js"]);
  const report = await scan(repo);
  expect(report.outcome, JSON.stringify(report.checks)).toBe("pass");
  expect(
    report.checks.find(
      (check) => check.checkId === "lint" && check.target === "b",
    ),
  ).toMatchObject({
    status: "completed",
    findings: [],
    eslintAnalysis: { baseline: "compared" },
  });
});

it("widens project lint when a non-source plugin input changes alongside source", async () => {
  const repo = await fixture(
    "import {readFileSync} from 'node:fs'; const blocked=readFileSync(new URL('./policy.md',import.meta.url),'utf8').trim()==='blocked'; export default [{plugins:{local:{rules:{policy:{create(c){return {Program(n){if(blocked)c.report({node:n,message:'Policy violation'});}};}}}}},rules:{'local/policy':'error'}}];",
  );
  await repo.write("policy.md", "allowed");
  await repo.write("other.js", "export const other = 1;\n");
  await repo.commitAll("plugin data");
  await repo.write("policy.md", "blocked");
  await repo.write("app.js", "export const value = 2;\n");
  await repo.git(["add", "policy.md", "app.js"]);
  const report = await scan(repo);
  expect(report.summary.findings).toContainEqual(
    expect.objectContaining({
      rule: "local/policy",
      location: expect.objectContaining({ file: "other.js" }),
    }),
  );
});

it("widens project lint when a package alias may resolve to a changed config helper", async () => {
  const repo = await fixture(
    'import rules from "#rules"; export default rules;',
  );
  await repo.write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      imports: { "#rules": "./rules.mjs" },
      devDependencies: { eslint: "9.39.5" },
    }),
  );
  await repo.write(
    "rules.mjs",
    'export default [{rules:{"no-undef":"off"}}];\n',
  );
  await repo.write("other.js", "missing();\n");
  await repo.commitAll("alias baseline");
  await repo.write(
    "rules.mjs",
    'export default [{rules:{"no-undef":"error"}}];\n',
  );
  await repo.git(["add", "rules.mjs"]);
  const report = await scan(repo);
  expect(report.summary.findings).toContainEqual(
    expect.objectContaining({
      rule: "no-undef",
      location: expect.objectContaining({ file: "other.js" }),
    }),
  );
});

it("widens project lint when a package self-reference resolves to a changed helper", async () => {
  const repo = await fixture(
    'import {severity} from "fixture/rules"; export default [{rules:{"no-undef":severity}}];',
  );
  await repo.write(
    "package.json",
    JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      exports: { "./rules": "./rules.mjs" },
      devDependencies: { eslint: "9.39.5" },
    }),
  );
  await repo.write("rules.mjs", 'export const severity = "off";\n');
  await repo.write("other.js", "missing();\n");
  await repo.commitAll("self-reference baseline");
  await repo.write("rules.mjs", 'export const severity = "error";\n');
  await repo.git(["add", "rules.mjs"]);
  const report = await scan(repo);
  expect(report.summary.findings).toContainEqual(
    expect.objectContaining({
      rule: "no-undef",
      location: expect.objectContaining({ file: "other.js" }),
    }),
  );
});

// Windows has no signal that a process can answer.
it.skipIf(process.platform === "win32")(
  "deletes its copy of the repository when a scan is stopped",
  async () => {
    const repo = await fixture("export default [];");
    const marker = join(repo.root, "node_modules/copy-path");
    await repo.write(
      "eslint.config.mjs",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, import.meta.dirname);
await new Promise((resolve) => setTimeout(resolve, 60_000));
export default [];`,
    );
    await repo.git(["add", "."]);
    const controller = new AbortController();
    const stopped = runScan({
      repositoryRoot: repo.root,
      cache: false,
      signal: controller.signal,
    }).catch(() => undefined);
    await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true);
    const copy = await readFile(marker, "utf8");
    expect(existsSync(copy)).toBe(true);
    controller.abort();
    await stopped;
    expect(existsSync(copy)).toBe(false);
  },
);
