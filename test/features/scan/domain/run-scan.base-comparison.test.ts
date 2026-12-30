import type { CommitConfigOptions } from "../../../../src/core/configuration/git-config.js";
import { describe, expect, it } from "vitest";
import type { GitClient } from "../../../../src/core/git/client.js";
import { GitCommandError } from "../../../../src/core/git/errors.js";
import {
  BaseComparisonError,
  type BaseComparison,
  type BaseComparisonErrorCode,
} from "../../../../src/features/scan/data/comparison/base.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import type { CommitRange } from "../../../../src/core/git/diff-options.js";
import { SnapshotError } from "../../../../src/core/git/snapshot/path.js";
import type { RunScanDependencies } from "../../../../src/features/scan/domain/run-scan-options.js";
import {
  runScan,
  config,
  nonEmptyChangeSet,
  emptyChangeSet,
  addedChangeSet,
  dependencies,
} from "./run-scan-fixture.js";

describe("runScan", () => {
  it("resolves a base once and passes its commit IDs to every committed source operation", async () => {
    const baselineCommit = "1111111111111111111111111111111111111111";
    const targetCommit = "2222222222222222222222222222222222222222";
    const comparison: BaseComparison = {
      requestedBase: "origin/main",
      baselineCommit,
      targetCommit,
    };
    const calls: string[] = [];
    const bootstrapGit = { kind: "bootstrap" } as unknown as GitClient;
    const configuredGit = { kind: "configured" } as unknown as GitClient;
    let gitCreations = 0;
    const commitSnapshots: SnapshotPair = {
      baselineDir: "/tmp/baseline",
      targetDir: "/tmp/target",
      baselineRef: baselineCommit,
      targetRef: targetCommit,
      unsupportedEntries: [],
      cleanup: async () => {
        calls.push("clean snapshots");
      },
    };
    const deps = {
      ...dependencies(calls),
      createGitClient: () =>
        gitCreations++ === 0 ? bootstrapGit : configuredGit,
      resolveBaseComparison: async (
        git: GitClient,
        requestedBase: string,
        signal?: AbortSignal,
      ) => {
        expect(git).toBe(bootstrapGit);
        expect(requestedBase).toBe("origin/main");
        expect(signal).toBeUndefined();
        calls.push("resolve base");
        return comparison;
      },
      loadIndexConfig: async () => {
        throw new Error("index config must not be called");
      },
      loadCommitConfig: async ({
        repositoryRoot: root,
        git,
        targetCommit: commit,
        explicitConfigPath: configPath,
        signal,
      }: CommitConfigOptions) => {
        expect([root, git, commit, configPath, signal]).toEqual([
          "/repo",
          bootstrapGit,
          targetCommit,
          undefined,
          undefined,
        ]);
        calls.push("load commit config");
        return config;
      },
      readIndexChangeSet: async () => {
        throw new Error("index changes must not be called");
      },
      readCommitChangeSet: async (
        git: GitClient,
        baseline: string,
        target: string,
      ) => {
        expect([git, baseline, target]).toEqual([
          configuredGit,
          baselineCommit,
          targetCommit,
        ]);
        calls.push("read commit changes");
        return nonEmptyChangeSet;
      },
      buildIndexSnapshots: async () => {
        throw new Error("index snapshots must not be called");
      },
      buildCommitSnapshots: async (
        root: string,
        git: GitClient,
        range: CommitRange,
      ) => {
        expect([root, git, range]).toEqual([
          "/repo",
          configuredGit,
          { baselineCommit, targetCommit },
        ]);
        calls.push("build commit snapshots");
        return commitSnapshots;
      },
    } satisfies RunScanDependencies;

    const report = await runScan({
      repositoryRoot: "/repo",
      baseRef: "origin/main",
      dependencies: deps,
    });

    expect(report).toMatchObject({
      mode: "base",
      baseline: baselineCommit,
      target: targetCommit,
      requestedBase: "origin/main",
      changedFileCount: 1,
    });
    expect(calls).toEqual([
      "resolve base",
      "load commit config",
      "read commit changes",
      "build commit snapshots",
      "inspect /tmp/baseline",
      "inspect /tmp/target",
      "dispatch checks",
      "evaluate policy",
      "clean snapshots",
    ]);
  });

  it("reports base resolution errors before configuration or check execution", async () => {
    const calls: string[] = [];
    const deps = {
      ...dependencies(calls),
      resolveBaseComparison: async () => {
        calls.push("resolve base");
        throw new BaseComparisonError(
          "BASE_REF_UNAVAILABLE",
          "private ref details",
        );
      },
      loadIndexConfig: async () => {
        throw new Error("index config must not be called");
      },
      loadCommitConfig: async () => {
        calls.push("load commit config");
        return config;
      },
      readIndexChangeSet: async () => {
        throw new Error("index changes must not be called");
      },
      readCommitChangeSet: async () => {
        calls.push("read commit changes");
        return nonEmptyChangeSet;
      },
      buildIndexSnapshots: async () => {
        throw new Error("index snapshots must not be called");
      },
      buildCommitSnapshots: async () => {
        calls.push("build commit snapshots");
        throw new Error("snapshots must not be built");
      },
    } satisfies RunScanDependencies;

    const report = await runScan({
      repositoryRoot: "/repo",
      baseRef: "missing-base",
      dependencies: deps,
    });

    expect(calls).toEqual(["resolve base"]);
    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      mode: "base",
      baseline: null,
      target: null,
      requestedBase: "missing-base",
      changedFileCount: null,
      checks: [{ error: { code: "BASE_REF_UNAVAILABLE" } }],
    });
    expect(JSON.stringify(report)).not.toContain("private ref details");
  });

  it.each<{
    code: BaseComparisonErrorCode;
    remediation: string;
  }>([
    {
      code: "BASE_REF_INVALID",
      remediation:
        "Choose a non-empty display-safe base ref that does not begin with '-', then retry.",
    },
    {
      code: "BASE_REF_UNAVAILABLE",
      remediation:
        "Fetch the requested base ref or choose one available locally, then retry.",
    },
    {
      code: "TARGET_COMMIT_UNAVAILABLE",
      remediation: "Check out or create a valid target commit, then retry.",
    },
    {
      code: "MERGE_BASE_UNAVAILABLE",
      remediation:
        "Fetch enough local history for both revisions or choose a base with shared history, then retry.",
    },
    {
      code: "MERGE_BASE_AMBIGUOUS",
      remediation: "Choose a base with one unambiguous merge base, then retry.",
    },
    {
      code: "REVISION_OUTPUT_INVALID",
      remediation:
        "Verify the local Git repository and Git executable, then retry.",
    },
  ])(
    "preserves sanitized base resolution code $code",
    async ({ code, remediation }) => {
      const report = await runScan({
        repositoryRoot: "/repo",
        baseRef: "origin/main",
        dependencies: dependencies([], {
          resolveBaseComparison: async () => {
            throw new BaseComparisonError(code, "private resolver details");
          },
        }),
      });

      expect(report).toMatchObject({
        outcome: "incomplete",
        mode: "base",
        requestedBase: "origin/main",
        checks: [{ error: { code, remediation } }],
      });
      expect(JSON.stringify(report)).not.toContain("private resolver details");
    },
  );

  it.each([
    `topic\u202Ehidden`,
    `topic\u2028hidden`,
    `topic\u2029hidden`,
    "x".repeat(257),
  ])(
    "never copies invalid requested-base text into an incomplete report",
    async (baseRef) => {
      const report = await runScan({
        repositoryRoot: "/repo",
        baseRef,
        dependencies: dependencies([], {
          resolveBaseComparison: async () => {
            throw new BaseComparisonError(
              "BASE_REF_INVALID",
              "invalid requested base",
            );
          },
        }),
      });

      expect(report).toMatchObject({
        outcome: "incomplete",
        mode: "base",
        baseline: null,
        target: null,
      });
      expect(report).not.toHaveProperty("requestedBase");
      expect(JSON.stringify(report)).not.toContain(baseRef);
    },
  );

  it("returns explicit resolved identities for an empty base comparison", async () => {
    const baselineCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const targetCommit = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const calls: string[] = [];
    const deps = {
      ...dependencies(calls),
      resolveBaseComparison: async () => ({
        requestedBase: "main",
        baselineCommit,
        targetCommit,
      }),
      loadIndexConfig: async () => {
        throw new Error("index config must not be called");
      },
      loadCommitConfig: async () => {
        calls.push("load commit config");
        return config;
      },
      readIndexChangeSet: async () => {
        throw new Error("index changes must not be called");
      },
      readCommitChangeSet: async () => {
        calls.push("read commit changes");
        return emptyChangeSet;
      },
      buildIndexSnapshots: async () => {
        throw new Error("index snapshots must not be called");
      },
      buildCommitSnapshots: async () => {
        throw new Error("commit snapshots must not be built");
      },
    } satisfies RunScanDependencies;

    const report = await runScan({
      repositoryRoot: "/repo",
      baseRef: "main",
      dependencies: deps,
    });

    expect(calls).toEqual(["load commit config", "read commit changes"]);
    expect(report).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      mode: "base",
      baseline: baselineCommit,
      target: targetCommit,
      requestedBase: "main",
      changedFileCount: 0,
      checks: [],
    });
  });

  it("propagates its abort signal to empty-index baseline resolution", async () => {
    const controller = new AbortController();
    let resolveStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });
    let receivedSignal: AbortSignal | undefined;
    const deps = dependencies([], {
      readIndexChangeSet: async () => emptyChangeSet,
      baselineForEmptyChange: async (_git, signal?: AbortSignal) => {
        receivedSignal = signal;
        resolveStarted?.();
        return new Promise<"HEAD" | null>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () =>
              reject(
                new GitCommandError("GIT_ABORTED", "Git command was aborted."),
              ),
            { once: true },
          );
        });
      },
    });

    const pending = runScan({
      repositoryRoot: "/repo",
      signal: controller.signal,
      dependencies: deps,
    });
    await started;
    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: "GIT_ABORTED" });
    expect(receivedSignal).toBe(controller.signal);
  });

  it.each([
    {
      phase: "change discovery",
      code: "CHANGE_DISCOVERY_FAILED",
      message: "Zedbee could not read the committed changes.",
    },
    {
      phase: "invalid target path",
      code: "INVALID_INDEX_PATH",
      message: "Zedbee refused an invalid committed repository path.",
    },
    {
      phase: "snapshot construction",
      code: "SNAPSHOT_CONSTRUCTION_FAILED",
      message: "Zedbee could not construct the committed snapshots.",
    },
    {
      phase: "target inspection",
      code: "TARGET_INSPECTION_FAILED",
      message: "Zedbee could not inspect the committed target snapshot.",
    },
  ])(
    "uses committed-target language for base-mode $phase failures",
    async ({ phase, code, message }) => {
      const baselineCommit = "a".repeat(40);
      const targetCommit = "b".repeat(40);
      const commitSnapshots: SnapshotPair = {
        baselineDir: "/tmp/base-baseline",
        targetDir: "/tmp/base-target",
        baselineRef: baselineCommit,
        targetRef: targetCommit,
        unsupportedEntries: [],
        cleanup: async () => undefined,
      };
      const deps = dependencies([], {
        resolveBaseComparison: async () => ({
          requestedBase: "main",
          baselineCommit,
          targetCommit,
        }),
        loadCommitConfig: async () => config,
        readCommitChangeSet: async () => {
          if (phase === "change discovery") throw new Error("private");
          return nonEmptyChangeSet;
        },
        buildCommitSnapshots: async () => {
          if (phase === "invalid target path") {
            throw new SnapshotError("INVALID_INDEX_PATH", "private");
          }
          if (phase === "snapshot construction") throw new Error("private");
          return commitSnapshots;
        },
        inspectRepository: async (snapshotRoot) => {
          if (
            phase === "target inspection" &&
            snapshotRoot.endsWith("target")
          ) {
            throw new Error("private");
          }
          return {
            snapshotRoot,
            packageManager: "npm",
            lockfiles: [],
            workspaces: [],
          };
        },
      });

      const report = await runScan({
        repositoryRoot: "/repo",
        baseRef: "main",
        dependencies: deps,
      });
      const failure = report.checks[0]?.error;

      expect(failure).toMatchObject({ code, message });
      expect(`${failure?.message} ${failure?.remediation}`).not.toMatch(
        /staged|Git index|stage it/iu,
      );
    },
  );

  it("reports a committed Git LFS pointer without staged-only language", async () => {
    const baselineCommit = "a".repeat(40);
    const targetCommit = "b".repeat(40);
    const report = await runScan({
      repositoryRoot: "/repo",
      baseRef: "main",
      dependencies: dependencies([], {
        resolveBaseComparison: async () => ({
          requestedBase: "main",
          baselineCommit,
          targetCommit,
        }),
        loadCommitConfig: async () => config,
        readCommitChangeSet: async () => addedChangeSet("assets/large.dat"),
        buildCommitSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: baselineCommit,
          targetRef: targetCommit,
          unsupportedEntries: [
            { path: "assets/large.dat", kind: "git-lfs-pointer" },
          ],
          cleanup: async () => undefined,
        }),
      }),
    });
    const failure = report.checks[0]?.error;

    expect(failure).toMatchObject({
      code: "GIT_LFS_POINTER",
      message:
        "Zedbee cannot inspect a Git LFS pointer in the committed target.",
      path: "assets/large.dat",
    });
    expect(`${failure?.message} ${failure?.remediation}`).not.toMatch(
      /staged|Git index|stage it/iu,
    );
  });
});
