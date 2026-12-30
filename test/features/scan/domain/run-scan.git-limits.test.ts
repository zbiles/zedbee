import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { loadConfigFromCommit } from "../../../../src/core/configuration/git-config.js";
import { GitClient, type GitOutput } from "../../../../src/core/git/client.js";
import { GitCommandError } from "../../../../src/core/git/errors.js";
import { resolveBaseComparison } from "../../../../src/features/scan/data/comparison/base.js";
import {
  runScan,
  nonEmptyChangeSet,
  dependencies,
} from "./run-scan-fixture.js";

function delayedGitCommand(delayMs: number) {
  return async (
    _args: readonly string[],
    options: Readonly<{ signal?: AbortSignal }>,
  ): Promise<GitOutput> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => resolve({ stdout: "", stderr: "", exitCode: 0 }),
        delayMs,
      );
      options.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          reject(new Error("cancelled"));
        },
        { once: true },
      );
    });
}

describe("runScan", () => {
  it("maps a bounded Git output failure to a sanitized incomplete report", async () => {
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        readIndexChangeSet: async () => {
          throw new GitCommandError(
            "GIT_OUTPUT_LIMIT_EXCEEDED",
            "sensitive Git output",
          );
        },
      }),
    });

    expect(report.checks[0]?.error?.code).toBe("GIT_OUTPUT_LIMIT_EXCEEDED");
    expect(report.outcome).toBe("incomplete");
    expect(JSON.stringify(report)).not.toContain("sensitive");
  });

  it.each([
    { timeout: undefined, noTimeout: false, expectedHardTimeoutMs: 30_000 },
    { timeout: "7ms", noTimeout: false, expectedHardTimeoutMs: 7 },
    { timeout: "7ms", noTimeout: true, expectedHardTimeoutMs: undefined },
  ])(
    "constructs the bootstrap Git client with bounded CLI policy %#",
    async ({ timeout, noTimeout, expectedHardTimeoutMs }) => {
      let bootstrapPolicy:
        ConstructorParameters<typeof GitClient>[1] | undefined;
      await runScan({
        repositoryRoot: "/repo",
        baseRef: "main",
        ...(timeout === undefined ? {} : { timeout }),
        ...(noTimeout ? { noTimeout: true } : {}),
        dependencies: dependencies([], {
          createGitClient: (_root, options) => {
            bootstrapPolicy = options;
            return {} as GitClient;
          },
          resolveBaseComparison: async () => {
            throw new Error("stop after bootstrap policy capture");
          },
        }),
      });

      expect(bootstrapPolicy?.resourcePolicy).toMatchObject({
        timeoutMs: expectedHardTimeoutMs,
        maxOutputBytes: 64 * 1024 * 1024,
      });
    },
  );

  it("applies the CLI timeout while resolving the requested base", async () => {
    const report = await runScan({
      repositoryRoot: "/repo",
      baseRef: "main",
      timeout: "5ms",
      dependencies: dependencies([], {
        createGitClient: (root, options) =>
          new GitClient(root, {
            ...options,
            runCommand: delayedGitCommand(20),
          }),
        resolveBaseComparison: async (git) => {
          await git.run(["rev-parse", "main"]);
          throw new Error("resolver unexpectedly completed");
        },
      }),
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      mode: "base",
      checks: [{ error: { code: "GIT_HARD_TIMEOUT" } }],
    });
  });

  it("preserves a CLI timeout from a hanging committed-config blob read", async () => {
    const baselineCommit = "1".repeat(40);
    const targetCommit = "2".repeat(40);
    const configBlob = "3".repeat(40);
    const delayed = delayedGitCommand(20);
    const report = await runScan({
      repositoryRoot: "/repo",
      baseRef: "main",
      timeout: "5ms",
      dependencies: dependencies([], {
        createGitClient: (root, options) =>
          new GitClient(root, {
            ...options,
            async runCommand(args, runOptions) {
              while (args[0] === "-c") args = args.slice(2);
              if (args[0] === "cat-file") return delayed(args, runOptions);
              if (args[0] === "merge-base") {
                return {
                  stdout: `${baselineCommit}\n`,
                  stderr: "",
                  exitCode: 0,
                };
              }
              if (args[0] === "ls-tree") {
                return {
                  stdout: `100644 blob ${configBlob}\t.zedbeerc.jsonc\0`,
                  stderr: "",
                  exitCode: 0,
                };
              }
              return {
                stdout: `${args.at(-1)?.startsWith("main") ? baselineCommit : targetCommit}\n`,
                stderr: "",
                exitCode: 0,
              };
            },
          }),
        resolveBaseComparison,
        loadCommitConfig: loadConfigFromCommit,
      }),
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      mode: "base",
      baseline: baselineCommit,
      target: targetCommit,
      requestedBase: "main",
      checks: [{ error: { code: "GIT_HARD_TIMEOUT" } }],
    });
  });

  it("continues after a configured Git soft timeout", async () => {
    const events: unknown[] = [];
    const warnAfterConfig = resolveConfig({
      schemaVersion: 2,
      git: { warnAfter: "5ms" },
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      onEvent: (event) => events.push(event),
      dependencies: dependencies([], {
        loadIndexConfig: async () => warnAfterConfig,
        createGitClient: (root, options) =>
          new GitClient(root, {
            ...options,
            runCommand: delayedGitCommand(20),
          }),
        readIndexChangeSet: async (git, signal) => {
          await git.run(["status"], signal === undefined ? {} : { signal });
          return nonEmptyChangeSet;
        },
      }),
    });

    expect(report.outcome).toBe("pass");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "git-soft-timeout" }),
    );
  });

  it("returns incomplete after an explicitly configured Git hard timeout", async () => {
    const hardTimeoutConfig = resolveConfig({
      schemaVersion: 2,
      git: { timeout: "5ms" },
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => hardTimeoutConfig,
        createGitClient: (root, options) =>
          new GitClient(root, {
            ...options,
            runCommand: delayedGitCommand(20),
          }),
        readIndexChangeSet: async (git, signal) => {
          await git.run(["status"], signal === undefined ? {} : { signal });
          return nonEmptyChangeSet;
        },
      }),
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      checks: [{ error: { code: "GIT_HARD_TIMEOUT" } }],
    });
  });

  it("bypasses a configured Git hard timeout when noTimeout is set", async () => {
    const hardTimeoutConfig = resolveConfig({
      schemaVersion: 2,
      git: { timeout: "5ms" },
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      noTimeout: true,
      dependencies: dependencies([], {
        loadIndexConfig: async () => hardTimeoutConfig,
        createGitClient: (root, options) =>
          new GitClient(root, {
            ...options,
            runCommand: delayedGitCommand(20),
          }),
        readIndexChangeSet: async (git, signal) => {
          await git.run(["status"], signal === undefined ? {} : { signal });
          return nonEmptyChangeSet;
        },
      }),
    });

    expect(report.outcome).toBe("pass");
  });
});
