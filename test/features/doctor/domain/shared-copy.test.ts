import { access } from "node:fs/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import { diagnoseSetup } from "../../../../src/features/doctor/domain/diagnostics.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const copies = vi.hoisted(() => ({
  made: [] as SnapshotPair[],
  refuseRemoval: false,
}));

vi.mock(
  import("../../../../src/core/git/snapshot/build.js"),
  async (original) => {
    const actual = await original();
    return {
      ...actual,
      buildSnapshotPair: async (...request) => {
        const pair = await actual.buildSnapshotPair(...request);
        copies.made.push(pair);
        return {
          ...pair,
          cleanup: async () => {
            await pair.cleanup();
            if (copies.refuseRemoval) throw new Error("still in use");
          },
        };
      },
    };
  },
);

const offline = {
  acquireServiceExecutor: async () => {
    throw new Error("no service in this test");
  },
};

async function repository(): Promise<string> {
  const repo = await createGitRepository("zedbee-doctor-copy-");
  await repo.write("package.json", '{"name":"sample","version":"1.0.0"}');
  await repo.commitAll("fixture");
  return repo.root;
}

beforeEach(() => {
  copies.made.length = 0;
  copies.refuseRemoval = false;
});

describe("the staged copy doctor checks", () => {
  it("is made once for every check, then removed", async () => {
    const cwd = await repository();
    const diagnostics = await diagnoseSetup({ cwd, environment: {} }, offline);

    expect(
      diagnostics
        .filter(({ id }) =>
          [
            "snapshot-creation",
            "workspace-inspection",
            "project-prettier",
            "lockfile-support",
          ].includes(id),
        )
        .map(({ status }) => status),
    ).toEqual(["pass", "pass", "pass", "pass"]);
    expect(copies.made).toHaveLength(1);
    await expect(access(copies.made[0]!.targetDir)).rejects.toThrow();
  });

  it("fails only its own check when it cannot be removed", async () => {
    const cwd = await repository();
    copies.refuseRemoval = true;
    const diagnostics = await diagnoseSetup({ cwd, environment: {} }, offline);

    expect(
      diagnostics.filter(({ status }) => status === "fail").map(({ id }) => id),
    ).toEqual(["snapshot-creation", "background-service"]);
  });

  it("is removed when doctor is cancelled", async () => {
    const cwd = await repository();
    const controller = new AbortController();
    await expect(
      diagnoseSetup(
        { cwd, environment: {}, signal: controller.signal },
        {
          acquireServiceExecutor: async () => {
            controller.abort();
            throw new Error("cancelled");
          },
        },
      ),
    ).rejects.toThrow();
    expect(copies.made).toHaveLength(1);
    await expect(access(copies.made[0]!.targetDir)).rejects.toThrow();
  });
});
