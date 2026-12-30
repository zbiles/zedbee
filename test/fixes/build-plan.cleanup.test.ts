import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { GitClient } from "../../src/git/client.js";
import { buildSnapshotPair } from "../../src/git/snapshot/build.js";
import {
  buildFixPlan,
  FixPlanCleanupError,
} from "../../src/fixes/build-plan.js";
import { createGitRepository } from "../helpers/git-repository.js";
import {
  directories,
  changeSet,
  inspection,
  fixture,
  planDependencies,
} from "./build-plan-fixture.js";

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("buildFixPlan", () => {
  it("passes cancellation into discovery and snapshot construction", async () => {
    const files = await fixture();
    const calls: string[] = [];
    const controller = new AbortController();
    let discoverySignal: AbortSignal | undefined;
    let snapshotSignal: AbortSignal | undefined;
    const dependencies = planDependencies(files, calls);
    await buildFixPlan({
      repositoryRoot: files.root,
      signal: controller.signal,
      dependencies: {
        ...dependencies,
        readChangeSet: async (_git, signal?: AbortSignal) => {
          discoverySignal = signal;
          return changeSet;
        },
        buildSnapshots: async (root, git, signal?: AbortSignal) => {
          snapshotSignal = signal;
          return dependencies.buildSnapshots(root, git);
        },
      },
    });
    expect(discoverySignal).toBe(controller.signal);
    expect(snapshotSignal).toBe(controller.signal);
    expect(calls).toEqual(["cleanup"]);
  });

  it("retains the primary failure when snapshot cleanup also fails", async () => {
    const files = await fixture();
    const calls: string[] = [];
    const primary = new Error("private worker failure");
    const dependencies = planDependencies(files, calls);
    const error = await buildFixPlan({
      repositoryRoot: files.root,
      dependencies: {
        ...dependencies,
        dispatch: async () => {
          throw primary;
        },
        buildSnapshots: async (root, git) => ({
          ...(await dependencies.buildSnapshots(root, git)),
          cleanup: async () => {
            calls.push("cleanup");
            throw new Error("private cleanup failure");
          },
        }),
      },
    }).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(FixPlanCleanupError);
    expect(error).toHaveProperty("cause", primary);
    expect(error).toHaveProperty(
      "primaryFailure.code",
      "CHECK_DISPATCH_FAILED",
    );
    expect((error as Error).message).not.toContain("private");
    expect(calls).toEqual(["cleanup"]);
  });

  it("cleans snapshots before rejecting unsupported staged input", async () => {
    const files = await fixture();
    const calls: string[] = [];

    await expect(
      buildFixPlan({
        repositoryRoot: files.root,
        selectedChecks: ["lint"],
        dependencies: planDependencies(files, calls, {
          buildSnapshots: async () => ({
            baselineDir: files.baseline,
            targetDir: files.target,
            baselineRef: "HEAD",
            targetRef: "index",
            unsupportedEntries: [{ path: "src/value.ts", kind: "binary" }],
            cleanup: async () => {
              calls.push("cleanup");
            },
          }),
        }),
      }),
    ).rejects.toThrow("unsupported staged input");
    expect(calls).toEqual(["cleanup"]);
  });

  it("cleans snapshots when aborted after snapshot construction", async () => {
    const files = await fixture();
    const calls: string[] = [];
    const controller = new AbortController();

    await expect(
      buildFixPlan({
        repositoryRoot: files.root,
        selectedChecks: ["lint"],
        signal: controller.signal,
        dependencies: planDependencies(files, calls, {
          inspectRepository: async () => {
            controller.abort(new Error("cancelled"));
            return inspection(files.target);
          },
        }),
      }),
    ).rejects.toThrow("cancelled");
    expect(calls).toEqual(["cleanup"]);
  });

  it("does not construct a snapshot when configuration loading fails", async () => {
    const files = await fixture();
    const calls: string[] = [];

    await expect(
      buildFixPlan({
        repositoryRoot: files.root,
        selectedChecks: ["lint"],
        dependencies: planDependencies(files, calls, {
          loadConfig: async () => {
            throw new Error("invalid config");
          },
          buildSnapshots: async () => {
            calls.push("build");
            throw new Error("not reached");
          },
        }),
      }),
    ).rejects.toThrow("invalid config");
    expect(calls).toEqual([]);
  });

  it("reports an actionable snapshot path when final cleanup fails", async () => {
    const repository = await createGitRepository("zedbee-fix-plan-cleanup-");
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.ts", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.write("src/value.ts", "export const value = 2;\n");
    await repository.git(["add", "--", "src/value.ts"]);
    const git = new GitClient(repository.root);
    const pair = await buildSnapshotPair(repository.root, git);
    const calls: string[] = [];

    try {
      await expect(
        buildFixPlan({
          repositoryRoot: repository.root,
          selectedChecks: ["lint"],
          dependencies: planDependencies(
            {
              root: repository.root,
              baseline: pair.baselineDir,
              target: pair.targetDir,
            },
            calls,
            {
              buildSnapshots: async () => ({
                ...pair,
                cleanup: async () => {
                  calls.push("cleanup");
                  throw new Error("injected cleanup failure");
                },
              }),
            },
          ),
        }),
      ).rejects.toMatchObject({
        name: FixPlanCleanupError.name,
        temporaryPath: dirname(pair.targetDir),
      });
      expect(calls).toEqual(["cleanup"]);
    } finally {
      await pair.cleanup();
    }
  });
});
