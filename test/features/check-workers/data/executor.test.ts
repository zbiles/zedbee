import { describe, expect, it } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { withAnalyzerExecutionSession } from "../../../../src/features/check-workers/data/session.js";
import { runAnalyzerJob } from "../../../../src/features/check-workers/data/run-job.js";
import { mkdtemp, writeFile, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { existsSync } from "node:fs";
import { workerEntry, request } from "./executor-request-fixture.js";

describe("reusable analyzer executor", () => {
  it("runs one network lane while allowing the oldest eligible CPU job to proceed", async () => {
    const root = await mkdtemp(join(tmpdir(), "zedbee-network-lane-"));
    const executor = createLocalAnalyzerExecutor({ concurrency: 2 });
    const session = await executor.openSession();
    const config = resolveConfig({ schemaVersion: 2, profile: "fast" });
    const paths = [0, 1, 2].map((index) => join(root, `${index}.pid`));
    const networkRelease = join(root, "network-release");
    const cpuRelease = join(root, "cpu-release");
    const requests = (
      ["vulnerabilities", "vulnerabilities", "structuralSecurity"] as const
    ).map((checkId, index) => ({
      version: 1 as const,
      checkId,
      operation: "collect" as const,
      context: {
        repositoryRoot: JSON.stringify({
          path: paths[index],
          release: index === 2 ? cpuRelease : networkRelease,
        }),
        config,
        filePolicyConfig: config,
        policy: config.checks[checkId],
        snapshots: {
          baselineDir: root,
          targetDir: root,
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [],
        },
        baselineInspection: {
          snapshotRoot: root,
          packageManager: "unknown" as const,
          lockfiles: [],
          workspaces: [],
        },
        targetInspection: {
          snapshotRoot: root,
          packageManager: "unknown" as const,
          lockfiles: [],
          workspaces: [],
        },
        changeSet: { files: [], isEmpty: false },
        target: { id: ".", kind: "repository" as const, relativeRoot: "." },
      },
    }));
    const jobs = requests.map((input) => session.run(input, { workerEntry }));
    try {
      await expect
        .poll(() => existsSync(paths[0]!) && existsSync(paths[2]!), {
          timeout: 10000,
        })
        .toBe(true);
      expect(existsSync(paths[1]!)).toBe(false);
      await writeFile(networkRelease, "release");
      // The second network job starts once the first is done, CPU job or not.
      await Promise.all(jobs.slice(0, 2));
      await writeFile(cpuRelease, "release");
      expect(await Promise.all(jobs)).toHaveLength(3);
      expect(existsSync(paths[1]!)).toBe(true);
    } finally {
      await writeFile(networkRelease, "release");
      await writeFile(cpuRelease, "release");
      await Promise.allSettled(jobs);
      await executor.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  it.each([1, 2, 4] as const)(
    "enforces the configured %s worker bound with FIFO admission",
    async (concurrency) => {
      const root = await mkdtemp(join(tmpdir(), "zedbee-executor-limit-"));
      const executor = createLocalAnalyzerExecutor({ concurrency });
      const session = await executor.openSession();
      const release = join(root, "release");
      const paths = Array.from({ length: concurrency + 1 }, (_, index) =>
        join(root, `${index}.pid`),
      );
      const jobs = paths.map((path) => {
        const input = request("pid");
        input.input.source = JSON.stringify({ mode: "gate", path, release });
        return session.run(input, { workerEntry });
      });
      try {
        await expect
          .poll(() => paths.slice(0, concurrency).every(existsSync), {
            timeout: 10000,
          })
          .toBe(true);
        expect(existsSync(paths[concurrency]!)).toBe(false);
        await writeFile(release, "release");
        expect(await Promise.all(jobs)).toHaveLength(concurrency + 1);
        expect(existsSync(paths[concurrency]!)).toBe(true);
      } finally {
        await writeFile(release, "release");
        await Promise.allSettled(jobs);
        await executor.close();
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("rejects excess accepted jobs before reading or cloning another payload", async () => {
    const root = await mkdtemp(join(tmpdir(), "zedbee-admission-"));
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const session = await executor.openSession();
    const gate = request("pid");
    gate.input.source = JSON.stringify({
      mode: "gate",
      path: join(root, "pid"),
      release: join(root, "release"),
    });
    const jobs = Array.from({ length: 64 }, () =>
      session.run(gate, { workerEntry }).catch((error) => error),
    );
    let reads = 0;
    const excess = request("pid");
    Object.defineProperty(excess.input, "source", {
      enumerable: true,
      get() {
        reads++;
        return "ignored";
      },
    });
    try {
      await expect(session.run(excess, { workerEntry })).rejects.toMatchObject({
        code: "ANALYZER_CAPACITY",
        scope: "job",
      });
      expect(reads).toBe(0);
      await session.close();
      expect(
        (await Promise.all(jobs)).every(
          (value) => value.diagnostic?.category === "cancellation",
        ),
      ).toBe(true);
    } finally {
      await executor.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("cancels one active session while another remains usable and queued cancellation never starts", async () => {
    const root = await mkdtemp(join(tmpdir(), "zedbee-session-cancel-"));
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const first = await executor.openSession();
    const second = await executor.openSession();
    const input = request("pid");
    const path = join(root, "pids.json");
    input.input.source = JSON.stringify({ mode: "blocked", path });
    const pending = first.run(input, { workerEntry }).catch((error) => error);
    try {
      await expect
        .poll(
          async () => {
            try {
              return JSON.parse(await readFile(path, "utf8"));
            } catch {
              return undefined;
            }
          },
          { timeout: 10000 },
        )
        .toBeDefined();
      const abort = new AbortController();
      const queued = second
        .run(request("pid"), { workerEntry, signal: abort.signal })
        .catch((error) => error);
      abort.abort();
      expect(await queued).toMatchObject({
        diagnostic: { category: "cancellation" },
      });
      await Promise.all([first.close(), first.close()]);
      expect(await pending).toMatchObject({
        diagnostic: { category: "cancellation" },
      });
      const pids = JSON.parse(await readFile(path, "utf8"));
      for (const pid of [pids.workerPid, pids.childPid])
        expect(() => process.kill(pid, 0)).toThrow();
      expect(
        JSON.parse(await second.run(request("pid"), { workerEntry })).workerPid,
      ).toBeGreaterThan(0);
      await second.close();
    } finally {
      await executor.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  it("reuses the supervised worker for related jobs and scoped legacy calls", async () => {
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const session = await executor.openSession();
    try {
      const first = JSON.parse(
        await session.run(request("pid"), { workerEntry }),
      );
      const second = JSON.parse(
        await withAnalyzerExecutionSession(session, () =>
          runAnalyzerJob(request("pid"), { workerEntry }),
        ),
      );
      expect(first.workerPid).not.toBe(process.pid);
      expect(second.workerPid).toBe(first.workerPid);
    } finally {
      await session.close();
      await executor.close();
    }
    await expect(
      session.run(request("pid"), { workerEntry }),
    ).rejects.toThrow();
  });

  it.each([
    "duplicate",
    "stale",
    "unknown-field",
    "ready-before-result",
    "reply-then-crash",
  ])("rejects %s and retires the worker without retry", async (mode) => {
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const session = await executor.openSession();
    try {
      await expect(
        session.run(request(mode), { workerEntry }),
      ).rejects.toMatchObject({
        diagnostic: {
          category:
            mode === "reply-then-crash" ? "abnormal-exit" : "invalid-response",
        },
      });
      expect(
        JSON.parse(await session.run(request("pid"), { workerEntry }))
          .workerPid,
      ).toBeGreaterThan(0);
    } finally {
      await session.close();
      await executor.close();
    }
  });
});
