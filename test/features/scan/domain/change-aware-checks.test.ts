import { describe, expect, it } from "vitest";
import { execa } from "execa";
import { fileURLToPath } from "node:url";
import type { ScanEvent } from "../../../../src/features/check-engine/domain/dispatch/events.js";
import type { ProfileId } from "../../../../src/core/configuration/profile-ids.js";
import { renderJson } from "../../../../src/features/scan/domain/report/formats/json.js";
import { renderText } from "../../../../src/features/scan/domain/report/formats/text.js";
import { pythonCoverageNotices } from "../../../../src/features/scan/domain/report/sections/python-coverage.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

async function fixture(profile: ProfileId) {
  const repo = await createGitRepository("zedbee-change-aware-");
  await repo.write(
    "package.json",
    JSON.stringify({
      name: "synthetic",
      private: true,
      dependencies: { react: "19.0.0", "react-dom": "19.0.0" },
    }) + "\n",
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({ schemaVersion: 2, profile }) + "\n",
  );
  await repo.write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { strict: true, types: [] },
      include: ["src"],
    }) + "\n",
  );
  await repo.write("src/index.ts", "export const value = 1;\n");
  await repo.write("README.md", "# Notes\n\nOriginal.\n");
  await repo.write("script.py", "print('original')\n");
  await repo.write(".gitignore", "node_modules\n");
  await repo.commitAll("base");
  return repo;
}

const cases = [
  ["Python edit", "python"],
  ["Git ignore edit and Markdown untracking", "ignore-doc"],
  ["Markdown deletion", "delete-doc"],
  ["Markdown edit", "edit-doc"],
] as const;

describe.each(["fast", "recommended", "thorough"] as const)(
  "%s change-aware check jobs",
  (profile) => {
    it.each(cases)(
      "selects actual consumers for %s",
      async (_label, scenario) => {
        const repo = await fixture(profile);
        if (scenario === "python") {
          await repo.write("script.py", "print('updated')\n");
          expect((await repo.git(["add", "script.py"])).exitCode).toBe(0);
        } else if (scenario === "ignore-doc") {
          await repo.write(".gitignore", "node_modules\nREADME.md\n");
          expect(
            (await repo.git(["rm", "--cached", "README.md"])).exitCode,
          ).toBe(0);
          expect((await repo.git(["add", ".gitignore"])).exitCode).toBe(0);
        } else if (scenario === "delete-doc") {
          expect((await repo.git(["rm", "README.md"])).exitCode).toBe(0);
        } else {
          await repo.write("README.md", "# Notes\n\nUpdated.\n");
          expect((await repo.git(["add", "README.md"])).exitCode).toBe(0);
        }
        const events: ScanEvent[] = [];
        const report = await runScan({
          repositoryRoot: repo.root,
          cache: false,
          sourceExcerpts: "exclude",
          onEvent: (event) => events.push(event),
        });
        expect(report.outcome, JSON.stringify(report)).toBe("pass");
        const expected = [
          ...(scenario === "edit-doc" ? ["formatting"] : []),
          ...(profile !== "fast" && scenario !== "delete-doc"
            ? ["secrets"]
            : []),
        ].sort();
        expect(
          events
            .filter((event) => event.type === "check-running")
            .map((event) => event.checkId)
            .sort(),
        ).toEqual(expected);
        expect(
          events
            .filter((event) => event.type === "check-queued")
            .map((event) => event.checkId)
            .sort(),
        ).toEqual(expected);
      },
    );
  },
);

describe("language-independent secret scheduling", () => {
  it.each(["script.py", "README.md", ".gitignore"])(
    "still blocks a newly introduced secret in %s",
    async (path) => {
      const repo = await fixture("recommended");
      const syntheticToken = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
      await repo.write(path, `# Synthetic fixture\n\n${syntheticToken}\n`);
      expect((await repo.git(["add", path])).exitCode).toBe(0);
      const events: ScanEvent[] = [];
      const report = await runScan({
        repositoryRoot: repo.root,
        cache: false,
        sourceExcerpts: "exclude",
        onEvent: (event) => events.push(event),
      });
      expect(report.outcome).toBe("blocked");
      expect(report.summary.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            check: "secrets",
            location: expect.objectContaining({ file: path }),
          }),
        ]),
      );
      expect(
        events.some(
          (event) =>
            event.type === "check-running" && event.checkId === "secrets",
        ),
      ).toBe(true);
      expect(JSON.stringify([report, events])).not.toContain(syntheticToken);
    },
  );
});

describe("check exclusions", () => {
  it("queues no secrets job when every changed target is excluded", async () => {
    const repo = await fixture("recommended");
    await repo.write(
      ".zedbeerc.jsonc",
      JSON.stringify({
        schemaVersion: 2,
        profile: "recommended",
        exclusions: [
          {
            files: ["script.py"],
            checks: ["secrets"],
            reason: "Synthetic excluded input",
          },
        ],
      }),
    );
    await repo.commitAll("exclude synthetic input");
    await repo.write("script.py", "print('updated')\n");
    expect((await repo.git(["add", "script.py"])).exitCode).toBe(0);
    const events: ScanEvent[] = [];
    const report = await runScan({
      repositoryRoot: repo.root,
      cache: false,
      sourceExcerpts: "exclude",
      onEvent: (event) => events.push(event),
    });
    expect(report.outcome).toBe("pass");
    expect(events.filter((event) => event.type === "check-running")).toEqual(
      [],
    );
  });
});

describe("coverage for a scoped formatting policy", () => {
  it.each([
    {
      markdown: false,
      webMarkdown: false,
      reason: "The non-Python formatting check does not analyze Python files",
    },
    {
      markdown: true,
      webMarkdown: false,
      reason: "No applicable targets enabled by configuration",
    },
    { markdown: true, webMarkdown: true, reason: undefined },
  ])(
    "reports formatting coverage when markdown is $markdown and webMarkdown is $webMarkdown",
    async ({ markdown, webMarkdown, reason }) => {
      const repo = await fixture("recommended");
      await repo.write(
        ".zedbeerc.jsonc",
        JSON.stringify({
          schemaVersion: 2,
          profile: "recommended",
          overrides: [
            {
              files: ["**"],
              excludeFiles: ["web/**"],
              checks: { formatting: "off" },
            },
          ],
        }),
      );
      await repo.commitAll("Scope formatting to web");
      for (const path of ["api/one.py", "api/two.py", "api/test_three.py"]) {
        await repo.write(path, "print('updated')\n");
      }
      if (markdown) {
        for (const path of ["api/four.py", "api/AGENTS.md", "AGENTS.md"]) {
          await repo.write(path, "Synthetic test file\n");
        }
      }
      if (webMarkdown) await repo.write("web/README.md", "# Web notes\n");
      expect((await repo.git(["add", "."])).exitCode).toBe(0);
      const events: ScanEvent[] = [];
      const report = await runScan({
        repositoryRoot: repo.root,
        cache: false,
        onEvent: (event) => events.push(event),
      });
      expect(report.outcome).toBe("pass");
      expect(report.changedFileCount).toBe(webMarkdown ? 7 : markdown ? 6 : 3);
      expect(
        report.checks.filter(({ checkId }) => checkId === "formatting"),
      ).toEqual([
        webMarkdown
          ? expect.objectContaining({ status: "completed" })
          : expect.objectContaining({ status: "skipped", skipReason: reason }),
      ]);
      expect(
        events
          .filter(({ type }) => type === "check-running")
          .map(({ checkId }) => checkId)
          .sort(),
      ).toEqual(webMarkdown ? ["formatting", "secrets"] : ["secrets"]);
    },
  );
});

describe("Python skip explanations", () => {
  it("explains a Python edit alongside a deleted Python file", async () => {
    const repo = await fixture("recommended");
    await repo.write("remove.py", "print('removed')\n");
    await repo.commitAll("add Python file");
    await repo.write("script.py", "print('updated')\n");
    expect((await repo.git(["rm", "remove.py"])).exitCode).toBe(0);
    expect((await repo.git(["add", "script.py"])).exitCode).toBe(0);
    const report = await runScan({ repositoryRoot: repo.root, cache: false });
    expect(report.changedFileCount).toBe(2);
    expect(report.pythonCoverageNotice).toEqual({ fileCount: 1 });
    expect(JSON.parse(renderJson(report)).pythonCoverageNotice).toEqual({
      fileCount: 1,
      reason: "runtime-not-installed",
    });
    expect(pythonCoverageNotices(report)[0]).toContain(
      "Python checks skipped for 1 changed Python file (runtime not installed). From the repo root:",
    );
    expect(
      renderText(report, { width: 120, color: false }).replaceAll("\n", " "),
    ).toContain("npx --no-install zedbee python install");
    expect(
      pythonCoverageNotices({
        ...report,
        installedCliCommand: ["node", "./web/node_modules/zedbee/dist/cli.js"],
      })[0],
    ).toContain("node ./web/node_modules/zedbee/dist/cli.js python install");
    expect(
      report.checks.find(({ checkId }) => checkId === "lint"),
    ).toMatchObject({
      status: "skipped",
      skipReason:
        "The JavaScript/TypeScript check does not analyze Python files",
    });
    expect(
      report.checks.find(({ checkId }) => checkId === "formatting"),
    ).toMatchObject({
      status: "skipped",
      skipReason:
        "The non-Python formatting check does not analyze Python files",
    });
    expect(
      report.checks.find(({ checkId }) => checkId === "secrets")?.status,
    ).toBe("completed");
  });

  it.each([false, true])(
    "explains skipped checks with workspace=%s",
    async (workspace) => {
      const repo = await createGitRepository();
      if (workspace) {
        await repo.write("package.json", '{"name":"fixture","private":true}\n');
        await repo.write("src/index.js", "export const value = 1;\n");
      }
      await repo.write("README.md", "# Fixture\n");
      await repo.commitAll("base");
      await repo.write("api/value.py", "print('hello')\n");
      await repo.git(["add", "api/value.py"]);
      const report = await runScan({
        repositoryRoot: repo.root,
        cache: false,
        sourceExcerpts: "exclude",
      });
      for (const checkId of [
        "lint",
        "structuralSecurity",
        "cyclomaticComplexity",
        "readabilityComplexity",
        "formatting",
      ]) {
        expect(
          report.checks.find((check) => check.checkId === checkId),
        ).toMatchObject({
          status: "skipped",
          skipReason: expect.stringMatching(/Python/u),
        });
      }
      expect(
        report.checks.find((check) => check.checkId === "secrets")?.status,
      ).toBe("completed");
    },
  );
});

it("reports Python explanations in text and JSON CLI output", async () => {
  const repo = await createGitRepository();
  await repo.write("README.md", "# Fixture\n");
  await repo.commitAll("base");
  await repo.write("api/value.py", "print('hello')\n");
  await repo.git(["add", "api/value.py"]);
  const cli = fileURLToPath(
    new URL("../../../../dist/cli.js", import.meta.url),
  );
  for (const format of ["text", "json"]) {
    const result = await execa(
      process.execPath,
      [cli, "scan", "--no-service", "--format", format],
      { cwd: repo.root, reject: false },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Python");
    if (format === "json") {
      const report = JSON.parse(result.stdout);
      expect(
        report.checks.find(
          (check: { checkId: string }) => check.checkId === "secrets",
        ).status,
      ).toBe("completed");
      expect(
        report.checks.find(
          (check: { checkId: string }) => check.checkId === "lint",
        ),
      ).toMatchObject({
        status: "skipped",
        skipReason: expect.stringContaining("Python"),
      });
    }
  }
});

it("counts eligible Python files in mixed changes and ignores disabled policies", async () => {
  const repo = await createGitRepository();
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "fast",
      checks: {
        lint: "error",
        formatting: "off",
        structuralSecurity: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
      },
      overrides: [{ files: ["excluded.py"], checks: { lint: "off" } }],
    }),
  );
  await repo.write("README.md", "base\n");
  await repo.commitAll("base");
  await repo.write("app.py", "value = 1\n");
  await repo.write("types.pyi", "value: int\n");
  await repo.write("excluded.py", "value = 1\n");
  await repo.write("README.md", "changed\n");
  await repo.git(["add", "."]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(report.pythonCoverageNotice).toEqual({ fileCount: 2 });
  expect(pythonCoverageNotices(report)[0]).toContain("2 changed Python files");
});

it("does not report Python coverage when every Python check is disabled", async () => {
  const repo = await createGitRepository();
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "fast",
      checks: {
        lint: "off",
        formatting: "off",
        structuralSecurity: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
      },
    }),
  );
  await repo.commitAll("base");
  await repo.write("app.py", "value = 1\n");
  await repo.git(["add", "app.py"]);
  const report = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(report.pythonCoverageNotice).toBeUndefined();
});
