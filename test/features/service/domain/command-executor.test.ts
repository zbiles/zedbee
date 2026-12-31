import { ServicePathTooLongError } from "../../../../src/features/service/contract/path-too-long.js";
import { afterEach, expect, it, vi } from "vitest";
import { createCommandExecutor } from "../../../../src/features/service/domain/command-executor.js";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { executeScanCommand } from "../../../../src/features/scan/cli/command.js";
import { main } from "../../../../src/cli.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { DEFAULT_ANALYSIS_SESSION_DEPENDENCIES } from "../../../../src/features/analysis/domain/dependencies.js";
import { withAnalysisSession } from "../../../../src/features/analysis/domain/analysis-session.js";
import { deferred } from "../../../helpers/deferred.js";

const acquire = vi.hoisted(() => vi.fn());

vi.mock(
  "../../../../src/features/service/domain/client.js",
  async (original) => ({
    ...(await original<
      typeof import("../../../../src/features/service/domain/client.js")
    >()),
    acquireServiceExecutor: acquire,
  }),
);

afterEach(() => {
  vi.restoreAllMocks();
  acquire.mockReset();
});

it("shares one prepared acquisition across concurrent opens without opening a source session early", async () => {
  const local = createLocalAnalyzerExecutor();
  const pending = deferred<typeof local>();
  acquire.mockReturnValue(pending.promise);
  const executor = createCommandExecutor();
  try {
    executor.prepare?.();
    expect(acquire).toHaveBeenCalledTimes(1);
    executor.prepare?.();
    const first = executor.openSession(),
      second = executor.openSession();
    expect(acquire).toHaveBeenCalledTimes(1);
    pending.resolve(local);
    const sessions = await Promise.all([first, second]);
    expect(sessions[0]).not.toBe(sessions[1]);
    await Promise.all(sessions.map((session) => session.close()));
  } finally {
    pending.resolve(local);
    await executor.close();
    await local.close();
  }
});

it("runs locally when the temporary path leaves no room for the service", async () => {
  acquire.mockRejectedValue(new ServicePathTooLongError());
  const executor = createCommandExecutor();
  try {
    const session = await executor.openSession();
    await session.close();
  } finally {
    await executor.close();
  }
});

it("close-before-open awaits prepared acquisition and closes its returned owner", async () => {
  const local = createLocalAnalyzerExecutor();
  const pending = deferred<typeof local>();
  acquire.mockReturnValue(pending.promise);
  const executor = createCommandExecutor();
  executor.prepare?.();
  let closed = false;
  const closing = executor.close().then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  pending.resolve(local);
  await closing;
  await expect(local.openSession()).rejects.toThrow();
  await expect(executor.openSession()).rejects.toThrow();
});

it("observes a prepared failure immediately and preserves it for openSession", async () => {
  const pending = deferred<ReturnType<typeof createLocalAnalyzerExecutor>>();
  const failure = new Error("identity failure");
  acquire.mockReturnValue(pending.promise);
  const executor = createCommandExecutor();
  executor.prepare?.();
  expect(acquire).toHaveBeenCalledTimes(1);
  pending.reject(failure);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await expect(executor.openSession()).rejects.toBe(failure);
  await executor.close();
});

it("help and an actual empty index never acquire the service", async () => {
  const output = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true);
  expect(await main([process.execPath, "zedbee", "scan", "--help"])).toBe(0);
  output.mockRestore();
  const repository = await createGitRepository("zedbee-empty-acquisition-");
  const stdout: string[] = [];
  expect(
    await executeScanCommand(
      { cwd: repository.root, format: "json", color: false, animations: false },
      {
        stdinIsTTY: false,
        stdoutIsTTY: false,
        width: 80,
        env: {},
        writeStdout: (value) => stdout.push(value),
        writeStderr: () => {},
      },
    ),
  ).toBe(0);
  expect(JSON.parse(stdout.join("")).summary.incomplete).toBe(0);
  expect(acquire).not.toHaveBeenCalled();
});

it("command snapshot failure does not acquire an analyzer service", async () => {
  const repository = await createGitRepository("zedbee-prepared-failure-");
  await repository.write("index.js", "export const value = 1;\n");
  await repository.git(["add", "index.js"]);
  const local = createLocalAnalyzerExecutor();
  const pending = deferred<typeof local>(),
    snapshot = deferred<void>();
  acquire.mockReturnValue(pending.promise);
  let settled = false;
  const command = executeScanCommand(
    { cwd: repository.root, format: "json", color: false, animations: false },
    {
      stdinIsTTY: false,
      stdoutIsTTY: false,
      width: 80,
      env: {},
      writeStdout: () => {},
      writeStderr: () => {},
    },
    {
      resolveRepositoryRoot: async () => repository.root,
      scan: async (options) => {
        const outcome = await withAnalysisSession(
          {
            ...options,
            dependencies: {
              ...DEFAULT_ANALYSIS_SESSION_DEPENDENCIES,
              buildIndexSnapshots: async () => {
                snapshot.resolve();
                throw new Error("snapshot failed");
              },
            },
          },
          async () => {
            throw new Error("unreachable");
          },
        );
        if (!outcome.completed) throw outcome.error;
        return outcome.value;
      },
      openInk: async () => {
        throw new Error("unreachable");
      },
      preparePresentation: async () => {
        throw new Error("unreachable");
      },
    },
  );
  void command.then(() => {
    settled = true;
  });
  try {
    await snapshot.promise;
    expect(acquire).not.toHaveBeenCalled();
    await command;
    expect(settled).toBe(true);
  } finally {
    pending.resolve(local);
  }
  expect(await command).toBe(2);
  expect(acquire).not.toHaveBeenCalled();
  await local.close();
});
