import { describe, expect, it } from "vitest";
import { executeScanCommand } from "../../src/features/scan/cli/command.js";
import { loadConfigFromCommit } from "../../src/core/configuration/git-config.js";
import type { CheckResult } from "../../src/core/findings/types.js";
import { resolveConfig } from "../../src/core/configuration/profiles.js";
import {
  readCommitChangeSet,
  readStagedChangeSet,
} from "../../src/core/git/read-change-set.js";
import { resolveBaseComparison } from "../../src/features/scan/data/comparison/base.js";
import { GitClient } from "../../src/core/git/client.js";
import {
  buildCommitSnapshotPair,
  buildSnapshotPair,
} from "../../src/core/git/snapshot/build.js";
import { inspectRepository } from "../../src/core/project/inspect-repository.js";
import { evaluatePolicy } from "../../src/features/scan/domain/policy.js";
import { renderJson } from "../../src/features/scan/domain/report/formats/json.js";
import { renderText } from "../../src/features/scan/domain/report/formats/text.js";
import { runScan } from "../../src/features/scan/domain/run-scan.js";
import type { RunScanDependencies } from "../../src/features/scan/domain/run-scan-options.js";
import { createGitRepository } from "../helpers/git-repository.js";

function lintResult(): CheckResult {
  return {
    checkId: "lint",
    status: "completed",
    durationMs: 1,
    findings: [
      {
        id: "lint:src/value.ts:4",
        check: "lint",
        rule: "no-debugger",
        severity: "error",
        message: "Remove debugger.",
        location: { file: "src/value.ts", startLine: 4 },
        attribution: {
          kind: "range-overlap",
          staged: true,
          evidence: ["src/value.ts:4"],
        },
      },
    ],
  };
}

describe("partially staged reporting", () => {
  it("uses the indexed configuration when the working copy weakens it", async () => {
    const repository = await createGitRepository();
    const strictConfig = {
      schemaVersion: 2,
      profile: "fast",
      checks: {
        formatting: "error",
        lint: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
        structuralSecurity: "off",
        reactCorrectness: "off",
        reactAccessibility: "off",
      },
    } as const;
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify(strictConfig)}\n`,
    );
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value=2\n");
    await repository.git(["add", "--", "src/value.js"]);
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        ...strictConfig,
        checks: { ...strictConfig.checks, formatting: "off" },
      })}\n`,
    );

    const report = await runScan({ repositoryRoot: repository.root });

    expect(report.outcome).toBe("blocked");
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "formatting",
          findings: expect.arrayContaining([
            expect.objectContaining({
              location: expect.objectContaining({ file: "src/value.js" }),
            }),
          ]),
        }),
      ]),
    );
  });

  it("uses recommended defaults when the index has no configuration", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.commitAll("baseline without config");
    await repository.write("src/value.js", "export const value=2\n");
    await repository.git(["add", "--", "src/value.js"]);
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast","checks":{"formatting":"off"}}\n',
    );

    const report = await runScan({ repositoryRoot: repository.root });

    expect(report.outcome).toBe("blocked");
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "formatting",
          findings: expect.arrayContaining([
            expect.objectContaining({
              location: expect.objectContaining({ file: "src/value.js" }),
            }),
          ]),
        }),
      ]),
    );
  });

  it("rejects an oversized indexed configuration as invalid", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value = 2;\n");
    await repository.write(".zedbeerc.jsonc", " ".repeat(1024 * 1024 + 1));
    await repository.git(["add", "--", ".zedbeerc.jsonc", "src/value.js"]);

    const report = await runScan({ repositoryRoot: repository.root });

    expect(report).toMatchObject({
      outcome: "incomplete",
      checks: [{ error: { code: "CONFIG_INVALID" } }],
    });
  });

  it("treats an intent-to-add configuration as absent", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value=2\n");
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast","checks":{"formatting":"off"}}\n',
    );
    await repository.git(["add", "--intent-to-add", "--", ".zedbeerc.jsonc"]);
    await repository.git(["add", "--", "src/value.js"]);

    const report = await runScan({ repositoryRoot: repository.root });

    expect(report.outcome).toBe("blocked");
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "formatting",
          findings: expect.arrayContaining([expect.any(Object)]),
        }),
      ]),
    );
  });

  it("attaches source only from the staged target snapshot", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "src/value.ts",
      "one\ntwo\nthree\nexport const version = 'BASELINE';\n",
    );
    await repository.commitAll("baseline");
    await repository.write(
      "src/value.ts",
      "one\ntwo\nthree\nexport const version = 'STAGED-ONLY';\n",
    );
    await repository.git(["add", "--", "src/value.ts"]);
    await repository.write(
      "src/value.ts",
      "one\ntwo\nthree\nexport const version = 'WORKTREE-ONLY';\n",
    );

    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "error" },
      reporting: { source: "always" },
    });
    const git = new GitClient(repository.root);
    let tick = 0;
    const dependencies: RunScanDependencies = {
      resolveBaseComparison,
      loadIndexConfig: async () => config,
      loadCommitConfig: loadConfigFromCommit,
      createGitClient: () => git,
      readIndexChangeSet: readStagedChangeSet,
      readCommitChangeSet,
      buildIndexSnapshots: buildSnapshotPair,
      buildCommitSnapshots: buildCommitSnapshotPair,
      inspectRepository,
      baselineForEmptyChange: async () => "HEAD",
      dispatch: async () => [
        {
          result: lintResult(),
          policy: Object.freeze({ ...config.checks.lint }),
        },
      ],
      evaluate: evaluatePolicy,
      adapters: [],
      now: () => new Date("2026-08-15T00:00:00.000Z"),
      clock: () => tick++,
    };

    const report = await runScan({
      repositoryRoot: repository.root,
      reportingSurface: "json",
      dependencies,
    });

    expect(report.checks[0]?.findings[0]?.sourceExcerpt).toEqual({
      line: 4,
      text: "export const version = 'STAGED-ONLY';",
      redacted: false,
      truncated: false,
    });
    expect(JSON.stringify(report)).not.toMatch(/BASELINE|WORKTREE-ONLY/);
  });

  it("redacts every report surface when lint overlaps a staged secret finding", async () => {
    const stagedSecret = "RECOGNIZABLE-STAGED-SECRET-9f4c";
    const repository = await createGitRepository();
    await repository.write(
      "src/value.ts",
      "one\ntwo\nthree\nexport const token = 'BASELINE';\n",
    );
    await repository.commitAll("baseline");
    await repository.write(
      "src/value.ts",
      `one\ntwo\nthree\nexport const token = '${stagedSecret}';\n`,
    );
    await repository.git(["add", "--", "src/value.ts"]);
    await repository.write(
      "src/value.ts",
      "one\ntwo\nthree\nexport const token = 'WORKTREE-ONLY';\n",
    );

    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "error", secrets: "error" },
      reporting: { source: "always" },
    });
    const git = new GitClient(repository.root);
    const secretResult: CheckResult = {
      checkId: "secrets",
      status: "completed",
      durationMs: 1,
      findings: [
        {
          ...lintResult().findings[0]!,
          id: "secrets:src/value.ts:4",
          check: "secrets",
          rule: "generic-api-key",
          message: "A secret was detected.",
        },
      ],
    };
    let tick = 0;
    const dependencies: RunScanDependencies = {
      resolveBaseComparison,
      loadIndexConfig: async () => config,
      loadCommitConfig: loadConfigFromCommit,
      createGitClient: () => git,
      readIndexChangeSet: readStagedChangeSet,
      readCommitChangeSet,
      buildIndexSnapshots: buildSnapshotPair,
      buildCommitSnapshots: buildCommitSnapshotPair,
      inspectRepository,
      baselineForEmptyChange: async () => "HEAD",
      dispatch: async () => [
        {
          result: lintResult(),
          policy: Object.freeze({ ...config.checks.lint }),
        },
        {
          result: secretResult,
          policy: Object.freeze({ ...config.checks.secrets }),
        },
      ],
      evaluate: evaluatePolicy,
      adapters: [],
      now: () => new Date("2026-08-15T00:00:00.000Z"),
      clock: () => tick++,
    };

    const report = await runScan({
      repositoryRoot: repository.root,
      reportingSurface: "json",
      dependencies,
    });
    const lintExcerpt = report.checks.find(({ checkId }) => checkId === "lint")
      ?.findings[0]?.sourceExcerpt;

    expect(lintExcerpt).toEqual({
      line: 4,
      redacted: true,
      truncated: false,
    });
    expect(report.summary.findings).toHaveLength(2);
    for (const surface of [
      JSON.stringify(report),
      renderJson(report),
      renderText(report, { width: 120, color: false }),
    ]) {
      expect(surface).not.toContain(stagedSecret);
      expect(surface).not.toContain("BASELINE");
      expect(surface).not.toContain("WORKTREE-ONLY");
    }

    const stdout: string[] = [];
    const stderr: string[] = [];
    const exitCode = await executeScanCommand(
      {
        cwd: repository.root,
        format: "auto",
        color: false,
        animations: false,
      },
      {
        stdinIsTTY: false,
        stdoutIsTTY: false,
        width: 80,
        env: {},
        writeStdout: (value) => stdout.push(value),
        writeStderr: (value) => stderr.push(value),
      },
      {
        resolveRepositoryRoot: async () => repository.root,
        scan: async (options) => {
          expect(options.reportingSurface).toBe("text");
          return report;
        },
        openInk: async () => {
          throw new Error("redirected automatic output must not mount Ink");
        },
        preparePresentation: async (_report, options) => {
          expect(options).toEqual({
            requestedFormat: "auto",
            selectedFormat: "text",
          });
          return {
            automatic: true,
            reportStatus: "available",
            findings: report.summary.findings,
            totalFindingCount: report.summary.findings.length,
            abbreviated: false,
            reportPath: "/tmp/zedbee-reports/hash/complete.json",
            maximumAge: "24h",
            warnings: [],
          };
        },
      },
    );
    const automaticOutput = stdout.join("");

    expect(exitCode).toBe(1);
    expect(stderr).toEqual([]);
    expect(automaticOutput).toContain("SCAN RESULT");
    expect(automaticOutput.match(/COMPLETE REPORT/gu)).toHaveLength(1);
    expect(automaticOutput).not.toContain(stagedSecret);
    expect(automaticOutput).not.toContain("BASELINE");
    expect(automaticOutput).not.toContain("WORKTREE-ONLY");
  });
});

it("keeps a renamed import blocked until its repair is staged and preserves independent unsafe blockers", async () => {
  const { CHECK_IDS } = await import("../../src/core/catalog/check-ids.js");
  const repo = await createGitRepository("zedbee-staged-import-");
  await repo.write("package.json", '{"name":"staged-import","type":"module"}');
  await repo.write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        types: [],
      },
      include: ["src/**/*.ts"],
    }),
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      profile: "recommended",
      checks: Object.fromEntries(
        CHECK_IDS.map((id) => [
          id,
          ["lint", "types"].includes(id) ? "error" : "off",
        ]),
      ),
    }),
  );
  await repo.write("src/account.ts", "export const value = 1;\n");
  await repo.write(
    "src/index.ts",
    'import { value } from "./account";\nexport const result = value;\n',
  );
  await repo.commitAll("baseline");
  await repo.git(["mv", "src/account.ts", "src/renamed.ts"]);
  await repo.write(
    "src/index.ts",
    'import { value } from "./renamed";\nexport const result = value;\n',
  );
  const partial = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(partial.outcome).toBe("blocked");
  expect(
    partial.summary.findings.some((f) => f.rule === "typescript/TS2307"),
  ).toBe(true);
  await repo.git(["add", "src/index.ts"]);
  const repaired = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(repaired.outcome, JSON.stringify(repaired)).toBe("pass");
  await repo.write(
    "src/unsafe.ts",
    "declare const unsafe: any;\nexport const result = unsafe();\n",
  );
  await repo.git(["add", "src/unsafe.ts"]);
  const unsafe = await runScan({ repositoryRoot: repo.root, cache: false });
  expect(unsafe.outcome).toBe("blocked");
  expect(
    unsafe.summary.findings.some(
      (f) => f.rule === "@typescript-eslint/no-unsafe-call",
    ),
  ).toBe(true);
});
