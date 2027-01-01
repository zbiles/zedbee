import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import type { SecretLintCoreResult } from "@secretlint/types";
import { compareObservationSets } from "../../../../src/core/findings/attribution/compare.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { createSecretsAdapter } from "../../../../src/features/secrets/domain/adapter.js";
import { SECRET_LINT_CONFIG } from "../../../../src/core/checks/results/secret-lint-config.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type {
  ChangeSet,
  ChangedFile,
} from "../../../../src/core/git/change-set.js";
import { captureAnalysisSources } from "../../../../src/features/check-workers/data/capture-sources.js";
import { withAnalysisSourceCapture } from "../../../../src/core/files/source-capture.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import * as readJson from "../../../../src/core/files/read-contained-file.js";
import { createInspectionFixtures } from "../../../core/project/fixture.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";

async function context(
  files: readonly ChangedFile[],
): Promise<CheckRunContext> {
  const { baseline, staged: target, live } = await createInspectionFixtures();
  for (const fixture of [baseline, target, live]) {
    await fixture.writeJson("package.json", { name: "fixture" });
    await mkdir(`${fixture.root}/src`, { recursive: true });
  }
  const changeSet: ChangeSet = {
    files: new Map(files.map((file) => [file.path, file])),
    isEmpty: files.length === 0,
    containsAddedLine: (path, line) =>
      files
        .find((file) => file.path === path)
        ?.addedRanges.some(
          (range) => line >= range.start && line <= range.end,
        ) ?? false,
  };
  const config = resolveConfig({ schemaVersion: 2, profile: "recommended" });
  return {
    repositoryRoot: live.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: baseline.root,
      targetDir: target.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(baseline.root),
    targetInspection: await inspectRepository(target.root),
    target: { id: ".", kind: "repository", relativeRoot: "." },
    policy: config.checks.secrets,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}

function result(filePath: string, sourceContent: string): SecretLintCoreResult {
  return {
    filePath,
    sourceContent,
    sourceContentType: "text",
    messages: [
      {
        type: "message",
        ruleId: "@secretlint/secretlint-rule-github",
        ruleParentId: "@secretlint/secretlint-rule-preset-recommend",
        message: "masked",
        messageId: "GITHUB_TOKEN",
        range: [0, sourceContent.length],
        loc: {
          start: { line: 1, column: 0 },
          end: { line: 1, column: sourceContent.length },
        },
        severity: "error",
      },
    ],
  };
}

describe("secretsAdapter", () => {
  it("uses selected-target wording when there are no changed files", async () => {
    const run = await context([]);

    await expect(createSecretsAdapter().inspect(run)).resolves.toMatchObject({
      applies: false,
      reason: "No changed target files to scan",
    });
  });

  it("passes Zedbee's preset directly to lintSource and scans only changed pairs", async () => {
    const run = await context([
      {
        path: "src/changed.txt",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
      { path: "src/deleted.txt", status: "deleted", addedRanges: [] },
    ]);
    await writeFile(
      `${run.snapshots.baselineDir}/src/changed.txt`,
      "old-token",
    );
    await writeFile(`${run.snapshots.targetDir}/src/changed.txt`, "new-token");
    await writeFile(
      `${run.snapshots.baselineDir}/src/deleted.txt`,
      "deleted-token",
    );
    const calls: Array<{
      filePath: string;
      config: unknown;
      maskSecrets: boolean | undefined;
    }> = [];
    const adapter = createSecretsAdapter({
      lintSource: async ({ source, options }) => {
        calls.push({
          filePath: source.filePath,
          config: options.config,
          maskSecrets: options.maskSecrets,
        });
        return result(source.filePath, source.content);
      },
      comparisonKey: () => new Uint8Array(32).fill(1),
    });

    const collected = await adapter.collect(run);
    expect(collected.coverageEvidence).toBeUndefined();
    const base = await adapter.collect({ ...run, baseComparison: true });
    expect(base.coverageEvidence).toEqual({
      kind: "selected",
      paths: ["src/changed.txt"],
      total: 1,
    });
    calls.length = 2;
    expect(calls).toHaveLength(2);
    expect(calls.every(({ config }) => config === SECRET_LINT_CONFIG)).toBe(
      true,
    );
    expect(calls.every(({ maskSecrets }) => maskSecrets === true)).toBe(true);
    expect(calls.map(({ filePath }) => filePath)).toEqual([
      "src/changed.txt",
      "src/changed.txt",
    ]);
    expect(JSON.stringify(collected)).not.toMatch(
      /old-token|new-token|deleted-token/,
    );
  });

  it("uses the previous path for a rename baseline and the staged path for identity", async () => {
    const run = await context([
      {
        path: "src/new-name.txt",
        previousPath: "src/old-name.txt",
        status: "renamed",
        addedRanges: [],
      },
    ]);
    await writeFile(
      `${run.snapshots.baselineDir}/src/old-name.txt`,
      "same-token",
    );
    await writeFile(
      `${run.snapshots.targetDir}/src/new-name.txt`,
      "same-token",
    );
    const adapter = createSecretsAdapter({
      lintSource: async ({ source }) => result(source.filePath, source.content),
      comparisonKey: () => new Uint8Array(32).fill(2),
    });
    const collected = await adapter.collect(run);
    expect(collected.baselineObservations[0]?.location?.file).toBe(
      "src/old-name.txt",
    );
    expect(collected.targetObservations[0]?.location?.file).toBe(
      "src/new-name.txt",
    );
    expect(collected.baselineObservations[0]?.comparisonIdentity).toBe(
      collected.targetObservations[0]?.comparisonIdentity,
    );
    const findings = compareObservationSets(
      collected.baselineObservations,
      collected.targetObservations,
      {
        changedPaths: ["src/new-name.txt"],
        changedEntityIdentities: [],
        repositoryDelta: true,
      },
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.attribution.staged).toBe(false);
  });

  it("attributes a replacement secret at the same location to the staged change", async () => {
    const run = await context([
      {
        path: "src/secret.txt",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await writeFile(
      `${run.snapshots.baselineDir}/src/secret.txt`,
      "old-secret",
    );
    await writeFile(`${run.snapshots.targetDir}/src/secret.txt`, "new-secret");
    const adapter = createSecretsAdapter({
      lintSource: async ({ source }) => result(source.filePath, source.content),
      comparisonKey: () => new Uint8Array(32).fill(3),
    });

    const collected = await adapter.collect(run);
    const findings = compareObservationSets(
      collected.baselineObservations,
      collected.targetObservations,
      {
        changedPaths: ["src/secret.txt"],
        changedEntityIdentities: [],
        repositoryDelta: true,
        addedRanges: [{ file: "src/secret.txt", start: 1, end: 1 }],
      },
    );

    expect(findings).toHaveLength(1);
    expect(findings[0]?.attribution).toMatchObject({
      kind: "range-overlap",
      staged: true,
    });
  });

  it("does not report a secret removed by a staged deletion", async () => {
    const run = await context([
      { path: "src/deleted.txt", status: "deleted", addedRanges: [] },
    ]);
    await writeFile(
      `${run.snapshots.baselineDir}/src/deleted.txt`,
      "deleted-secret",
    );
    const adapter = createSecretsAdapter({
      lintSource: async () => {
        throw new Error("deleted files must not be linted");
      },
      comparisonKey: () => new Uint8Array(32),
    });

    await expect(adapter.collect(run)).resolves.toMatchObject({
      baselineObservations: [],
      targetObservations: [],
    });
  });

  it.each([false, true])(
    "accepts valid replacement characters and BOMs (captured=%s)",
    async (captured) => {
      const run = await context([
        {
          path: "text.txt",
          status: "added",
          addedRanges: [{ start: 1, end: 2 }],
        },
      ]);
      const source = "\ufeff" + "x".repeat(65531) + "😀\ufffd";
      await writeFile(`${run.snapshots.targetDir}/text.txt`, source);
      const adapter = createSecretsAdapter({
        lintSource: async ({ source }) =>
          result(source.filePath, source.content),
        comparisonKey: () => new Uint8Array(32),
      });
      const check = () =>
        expect(adapter.collect(run)).resolves.toMatchObject({
          targetObservations: expect.any(Array),
        });
      if (!captured) {
        await check();
        return;
      }
      const owner = (await captureAnalysisSources([
        { snapshotRoot: run.snapshots.targetDir, paths: ["text.txt"] },
      ]))!;
      try {
        await withAnalysisSourceCapture(owner, check);
      } finally {
        await owner.close();
      }
    },
  );

  it("scans included files in a mixed commit without reading excluded inputs", async () => {
    const run = await context([
      {
        path: "generated.txt",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
      {
        path: "included.txt",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const config = {
      ...run.config,
      exclusions: [
        {
          files: ["generated.txt"],
          checks: ["secrets"] as const,
          reason: "Generated fixture.",
        },
      ],
    };
    await writeFile(
      `${run.snapshots.targetDir}/generated.txt`,
      "x".repeat(LIMITS.secrets.fileBytes + 1),
    );
    await writeFile(`${run.snapshots.targetDir}/included.txt`, "included");
    const scanned: string[] = [];
    const adapter = createSecretsAdapter({
      lintSource: async ({ source }) => {
        scanned.push(source.filePath);
        return result(source.filePath, source.content);
      },
      comparisonKey: () => new Uint8Array(32),
    });
    const collected = await adapter.collect({
      ...run,
      config,
      policyForFile: testFilePolicyResolver(config, run.changeSet),
    });
    expect(scanned).toEqual(["included.txt"]);
    expect(collected.targetObservations).toHaveLength(1);
  });

  it("finds secrets in text that is not UTF-8", async () => {
    const run = await context([
      {
        path: "messages.properties",
        status: "modified",
        addedRanges: [{ start: 2, end: 2 }],
      },
    ]);
    const greeting = Buffer.from("greeting=caf\u00e9\n", "latin1");
    const token = Buffer.from(`token=ghp_${"a".repeat(36)}\n`);
    await writeFile(
      `${run.snapshots.baselineDir}/messages.properties`,
      greeting,
    );
    await writeFile(
      `${run.snapshots.targetDir}/messages.properties`,
      Buffer.concat([greeting, token]),
    );
    const result = await createSecretsAdapter().collect(run);
    expect(result.baselineObservations).toEqual([]);
    expect(result.targetObservations).toMatchObject([
      { location: { file: "messages.properties", startLine: 2 } },
    ]);
  });

  it("skips binary files and fails safely for invalid UTF-8 and over-limit text", async () => {
    const binaryRun = await context([
      {
        path: "asset.bin",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await writeFile(
      `${binaryRun.snapshots.targetDir}/asset.bin`,
      Buffer.from([0, 1, 2, 3]),
    );
    const lintSource = async (): Promise<SecretLintCoreResult> => {
      throw new Error("binary should not be linted");
    };
    await expect(
      createSecretsAdapter({
        lintSource,
        comparisonKey: () => new Uint8Array(32),
      }).collect(binaryRun),
    ).resolves.toMatchObject({ targetObservations: [] });

    const largeRun = await context([
      {
        path: "large.txt",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await writeFile(
      `${largeRun.snapshots.targetDir}/large.txt`,
      "x".repeat(LIMITS.secrets.fileBytes + 1),
    );
    await expect(
      createSecretsAdapter({
        lintSource,
        comparisonKey: () => new Uint8Array(32),
      }).collect(largeRun),
    ).rejects.toMatchObject({
      code: "SECRET_FILE_TOO_LARGE",
      path: "large.txt",
      remediation: expect.stringContaining("8 MiB"),
    });
  });

  it("finds a secret at the end of a large lockfile", async () => {
    const run = await context([
      {
        path: "package-lock.json",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await writeFile(
      `${run.snapshots.targetDir}/package-lock.json`,
      `${"x".repeat(2 * 1024 * 1024)}\ntoken=ghp_${"g".repeat(36)}\n`,
    );
    const { targetObservations } = await createSecretsAdapter().collect(run);
    expect(targetObservations.map(({ location }) => location)).toMatchObject([
      { file: "package-lock.json", startLine: 2 },
    ]);
  });

  it("skips links Git recorded and still scans the files beside them", async () => {
    const link = {
      status: "added",
      addedRanges: [{ start: 1, end: 1 }],
    } as const;
    const run = await context([
      { ...link, path: "CLAUDE.md" },
      { ...link, path: "docs" },
      { ...link, path: "src/plain.txt" },
    ]);
    const { targetDir } = run.snapshots;
    await symlink("package.json", `${targetDir}/CLAUDE.md`);
    await symlink("src", `${targetDir}/docs`);
    await writeFile(`${targetDir}/src/plain.txt`, "plain");
    const scanned: string[] = [];
    await createSecretsAdapter({
      lintSource: ({ source }) => {
        scanned.push(source.filePath);
        return Promise.resolve(result(source.filePath, source.content));
      },
      comparisonKey: () => new Uint8Array(32),
    }).collect({
      ...run,
      snapshots: { ...run.snapshots, symlinkPaths: ["CLAUDE.md", "docs"] },
    });
    expect(scanned).toEqual(["src/plain.txt"]);
  });

  it("fails safely when a required baseline file is missing or a target is a symlink", async () => {
    const missingBaselineRun = await context([
      {
        path: "src/value.txt",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await writeFile(
      `${missingBaselineRun.snapshots.targetDir}/src/value.txt`,
      "value",
    );
    const lintSource = async (): Promise<SecretLintCoreResult> => {
      throw new Error("unsafe input should not be linted");
    };
    await expect(
      createSecretsAdapter({
        lintSource,
        comparisonKey: () => new Uint8Array(32),
      }).collect(missingBaselineRun),
    ).rejects.toMatchObject({
      code: "SECRET_FILE_UNSAFE",
      path: "src/value.txt",
    });

    const symlinkRun = await context([
      {
        path: "src/link.txt",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await symlink(
      "../package.json",
      `${symlinkRun.snapshots.targetDir}/src/link.txt`,
    );
    const symlinkFailure = await createSecretsAdapter({
      lintSource,
      comparisonKey: () => new Uint8Array(32),
    })
      .collect(symlinkRun)
      .catch((error: unknown) => error);
    expect(symlinkFailure).toMatchObject({
      code: "SECRET_FILE_UNSAFE",
      path: "src/link.txt",
    });
    expect(JSON.stringify(symlinkFailure)).not.toMatch(/staged|Git index/iu);
  });

  it("turns unknown analyzer failures into one safe incomplete error", async () => {
    const run = await context([
      {
        path: "src/secret.txt",
        status: "added",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    await writeFile(`${run.snapshots.targetDir}/src/secret.txt`, "secret");
    const adapter = createSecretsAdapter({
      lintSource: async () => {
        throw new Error("private analyzer output");
      },
      comparisonKey: () => new Uint8Array(32),
    });
    const error = await adapter.collect(run).catch((caught: unknown) => caught);
    expect(error).toMatchObject({
      code: "SECRETLINT_ANALYSIS_FAILED",
      message: "Secret analysis could not be completed safely.",
    });
    expect(JSON.stringify(error)).not.toContain("private analyzer output");
  });

  it("does not start further source groups after an ordinary read failure", async () => {
    const files = Array.from({ length: 24 }, (_, index) => ({
      path: `src/note-${String(index).padStart(2, "0")}.txt`,
      status: "added" as const,
      addedRanges: [{ start: 1, end: 1 }],
    }));
    const run = await context(files);
    await Promise.all(
      files.map(({ path }) =>
        writeFile(`${run.snapshots.targetDir}/${path}`, "ordinary note"),
      ),
    );
    const attempted: string[] = [];
    const read = readJson.readContainedFile;
    const spy = vi
      .spyOn(readJson, "readContainedFile")
      .mockImplementation(async (...args) => {
        attempted.push(args[1]);
        if (args[1] === "src/note-00.txt") {
          throw Object.assign(new Error("Simulated I/O failure"), {
            code: "EIO",
          });
        }
        return read(...args);
      });
    try {
      await expect(createSecretsAdapter().collect(run)).rejects.toMatchObject({
        code: "SECRETLINT_ANALYSIS_FAILED",
      });
      expect(attempted).toContain("src/note-00.txt");
      expect(attempted.length).toBeLessThanOrEqual(8);
      expect(attempted).not.toContain("src/note-08.txt");
    } finally {
      spy.mockRestore();
    }
  });

  it("settles the paired read before returning an ordinary read failure", async () => {
    const path = "src/note.txt";
    const run = await context([
      { path, status: "modified", addedRanges: [{ start: 1, end: 1 }] },
    ]);
    await Promise.all([
      writeFile(`${run.snapshots.baselineDir}/${path}`, "old note"),
      writeFile(`${run.snapshots.targetDir}/${path}`, "new note"),
    ]);
    let baselineFailed!: () => void;
    const failed = new Promise<void>((resolve) => {
      baselineFailed = resolve;
    });
    let targetStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      targetStarted = resolve;
    });
    let releaseTarget!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseTarget = resolve;
    });
    const read = readJson.readContainedFile;
    const spy = vi
      .spyOn(readJson, "readContainedFile")
      .mockImplementation(async (...args) => {
        if (args[0].snapshotRoot === run.baselineInspection.snapshotRoot) {
          baselineFailed();
          throw Object.assign(new Error("Simulated I/O failure"), {
            code: "EIO",
          });
        }
        targetStarted();
        await released;
        return read(...args);
      });
    let completed = false;
    const pending = createSecretsAdapter()
      .collect(run)
      .catch((error: unknown) => {
        completed = true;
        return error;
      });
    try {
      await Promise.all([failed, started]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(completed).toBe(false);
    } finally {
      releaseTarget();
      await pending;
      spy.mockRestore();
    }
    expect(await pending).toMatchObject({ code: "SECRETLINT_ANALYSIS_FAILED" });
  });
});
