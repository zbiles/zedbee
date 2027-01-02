import { LIMITS } from "../../../../src/shared/settings/limits.js";
import { describe, expect, it } from "vitest";
import { createLocalAnalyzerExecutor } from "../../../../src/features/check-workers/data/executor.js";
import { mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import {
  capturedSourceInput,
  withAnalysisSourceCapture,
} from "../../../../src/core/files/source-capture.js";
import { captureAnalysisSources } from "../../../../src/features/check-workers/data/capture-sources.js";
import { exportAnalysisSourceCapture } from "../../../../src/core/files/source-transport.js";
import { importAnalysisSourceCapture } from "../../../../src/core/files/source-transport.js";
import { readContainedFile } from "../../../../src/core/files/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../../src/core/files/capture-snapshot-registry.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { serializeCheckContext } from "../../../../src/core/checks/contract/serialized-context.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { workerEntry, request } from "./executor-request-fixture.js";

describe("reusable analyzer executor", () => {
  it("reports failed session reset and retires before another session starts", async () => {
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const first = await executor.openSession();
    try {
      const pid = JSON.parse(
        await first.run(request("reset-failure"), { workerEntry }),
      ).workerPid;
      await expect(first.close()).rejects.toThrow(/reset/);
      expect(() => process.kill(pid, 0)).toThrow();
      const second = await executor.openSession();
      expect(
        JSON.parse(await second.run(request("pid"), { workerEntry })).workerPid,
      ).not.toBe(pid);
      await second.close();
    } finally {
      await executor.close();
    }
  });
  it("bounds open session admission and rejects oversized payloads before worker startup", async () => {
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    try {
      const sessions = await Promise.all(
        Array.from({ length: 32 }, () => executor.openSession()),
      );
      await expect(executor.openSession()).rejects.toThrow(/capacity/i);
      const oversized = request("pid");
      oversized.input.source = "x".repeat(LIMITS.analyzerJobs.requestBytes / 2);
      await expect(
        sessions[0]!.run(oversized, { workerEntry }),
      ).rejects.toThrow(/capacity/i);
      await sessions[0]!.close();
      await (await executor.openSession()).close();
    } finally {
      await executor.close();
    }
  });
  it("binds real source bytes to one scan and refreshes the same path for new or unbound sessions", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "executor-epoch",
      private: true,
    });
    await fixture.write(
      "src/app.ts",
      "export function branch(value: boolean) { if (value) return 1; return 0; }",
    );
    const inspection = await inspectRepository(fixture.root);
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "fast",
      checks: { cyclomaticComplexity: { max: 1 } },
    });
    const context: CheckRunContext = {
      repositoryRoot: fixture.root,
      snapshots: {
        baselineDir: fixture.root,
        targetDir: fixture.root,
        baselineRef: "HEAD",
        targetRef: "index",
        unsupportedEntries: [],
      },
      baselineInspection: inspection,
      targetInspection: inspection,
      target: { id: ".", kind: "workspace", relativeRoot: "." },
      changeSet: {
        files: new Map([
          [
            "src/app.ts",
            {
              path: "src/app.ts",
              status: "modified",
              addedRanges: [{ start: 1, end: 1 }],
            },
          ],
        ]),
        isEmpty: false,
        containsAddedLine: () => true,
      },
      config,
      policy: config.checks.cyclomaticComplexity,
      policyForFile: testFilePolicyResolver(config),
      signal: new AbortController().signal,
    };
    const input = {
      version: 1 as const,
      checkId: "cyclomaticComplexity" as const,
      operation: "collect" as const,
      context: serializeCheckContext(context),
    };
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    try {
      const first = await executor.openSession({
        sourceSelections: [
          { snapshotRoot: fixture.root, paths: ["src/app.ts"] },
        ],
      });
      await fixture.write(
        "src/app.ts",
        "export function branch() { return 0; }",
      );
      expect(
        (await first.run(input)).targetObservations[0]?.metric?.value,
      ).toBe(2);
      expect(
        (await first.run(input)).targetObservations[0]?.metric?.value,
      ).toBe(2);
      await first.close();
      const second = await executor.openSession({
        sourceSelections: [
          { snapshotRoot: fixture.root, paths: ["src/app.ts"] },
        ],
      });
      expect(
        (await second.run(input)).targetObservations[0]?.metric?.value,
      ).toBe(1);
      await second.close();
      const live = await executor.openSession();
      expect((await live.run(input)).targetObservations[0]?.metric?.value).toBe(
        1,
      );
      await fixture.write(
        "src/app.ts",
        "export function branch(value: boolean) { if (value) return 1; return 0; }",
      );
      expect((await live.run(input)).targetObservations[0]?.metric?.value).toBe(
        2,
      );
      await live.close();
    } finally {
      await executor.close();
    }
  });

  it("keeps an acknowledged result complete after a later idle crash", async () => {
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const session = await executor.openSession();
    try {
      const first = JSON.parse(
        await session.run(request("idle-crash"), { workerEntry }),
      );
      await expect
        .poll(() => {
          try {
            process.kill(first.supervisorPid, 0);
            return true;
          } catch {
            return false;
          }
        })
        .toBe(false);
      const second = JSON.parse(
        await session.run(request("pid"), { workerEntry }),
      );
      expect(second.workerPid).not.toBe(first.workerPid);
    } finally {
      await session.close();
      await executor.close();
    }
  });

  it("reuses a healthy PID across explicit session release", async () => {
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    try {
      const first = await executor.openSession();
      const pid = JSON.parse(
        await first.run(request("pid"), { workerEntry }),
      ).workerPid;
      await first.close();
      const second = await executor.openSession();
      expect(
        JSON.parse(await second.run(request("pid"), { workerEntry })).workerPid,
      ).toBe(pid);
      await second.close();
    } finally {
      await executor.close();
    }
  });

  it("transports one checked epoch and rejects mutated wire metadata", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "zedbee-epoch-")));
    try {
      await writeFile(join(root, "a.js"), "old");
      const capture = (await captureAnalysisSources([
        { snapshotRoot: root, paths: ["a.js", "missing.js"] },
      ]))!;
      const wire = exportAnalysisSourceCapture(capture)!;
      const relativeCanonical = structuredClone(wire);
      const rootEntry = relativeCanonical.roots[0]!.entries[0]!;
      (rootEntry as any).canonicalPath = relative(
        process.cwd(),
        rootEntry.canonicalPath,
      );
      expect(() => importAnalysisSourceCapture(relativeCanonical)).toThrow(
        "Invalid source capture transport",
      );
      const importedWire = structuredClone(wire);
      const imported = importAnalysisSourceCapture(importedWire);
      const originalInode =
        importedWire.roots[0]!.files[0]![1].entry!.lexicalIdentity.inode;
      (
        importedWire.roots[0]!.files[0]![1].entry!.lexicalIdentity as any
      ).inode = originalInode + 1n;
      expect(
        await withAnalysisSourceCapture(
          imported,
          async () =>
            capturedSourceInput(root, "a.js")!.entry!.lexicalIdentity.inode,
        ),
      ).toBe(originalInode);
      await writeFile(join(root, "a.js"), "new");
      const registry = await captureSnapshotRegistry(root);
      expect(
        await withAnalysisSourceCapture(imported, () =>
          readContainedFile(registry, "a.js"),
        ),
      ).toBe("old");
      await capture.close();
      expect(
        await withAnalysisSourceCapture(imported, () =>
          readContainedFile(registry, "a.js"),
        ),
      ).toBe("old");
      const bad = structuredClone(wire) as any;
      bad.roots[0].files[0][1].byteLength = -1;
      expect(() => importAnalysisSourceCapture(bad)).toThrow();
      const duplicate = structuredClone(wire) as any;
      duplicate.roots[0].entries.push(duplicate.roots[0].entries[0]);
      expect(() => importAnalysisSourceCapture(duplicate)).toThrow();
      await imported.close();
      await expect(
        withAnalysisSourceCapture(imported, () =>
          readContainedFile(registry, "a.js"),
        ),
      ).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("stops surviving descendants before session release completes", async () => {
    const root = await mkdtemp(join(tmpdir(), "zedbee-release-tree-"));
    const executor = createLocalAnalyzerExecutor({ concurrency: 1 });
    const session = await executor.openSession();
    try {
      const input = request("pid");
      input.input.source = JSON.stringify({ mode: "surviving-descendant" });
      const pids = JSON.parse(await session.run(input, { workerEntry }));
      await session.close();
      for (const pid of [pids.workerPid, pids.childPid])
        expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      await executor.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
