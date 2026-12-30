import { describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { CHECK_METADATA } from "../../../../src/core/checks/contract/metadata.js";
import { createManagedAdapters } from "../../../../src/features/check-engine/domain/descriptors.js";
import {
  serializeCheckContext,
  restoreCheckContext,
} from "../../../../src/core/checks/contract/serialized-context.js";
import { runAnalyzerJob } from "../../../../src/features/check-workers/data/run-job.js";
import { context } from "../../check-workers/data/descriptor-context-fixture.js";

describe("default managed execution descriptors", () => {
  it.each(Object.keys(CHECK_METADATA))(
    "routes %s execution through the shared runner",
    async (id) => {
      const run = vi.fn().mockResolvedValue(
        id === "formatting"
          ? { checkId: id, status: "completed", durationMs: 0, findings: [] }
          : {
              checkId: id,
              target: context().target,
              baselineObservations: [],
              targetObservations: [],
            },
      );
      const adapter = createManagedAdapters(run as never).find(
        (adapter) => adapter.id === id,
      )!;
      const input = context();
      if (adapter.output === "observations") await adapter.collect(input);
      else await adapter.check(input);
      expect(run).toHaveBeenCalledWith(
        expect.objectContaining({
          version: 1,
          checkId: id,
          operation: id === "formatting" ? "check" : "collect",
        }),
        { signal: input.signal },
      );
      if (adapter.planFixes) {
        await adapter.planFixes(input, []);
        expect(run).toHaveBeenLastCalledWith(
          expect.objectContaining({
            checkId: id,
            operation: "planFixes",
            findings: [],
          }),
          { signal: input.signal },
        );
      }
    },
  );
  it("round-trips change lookup and authoritative rename-aware file policy as data", () => {
    const original = context();
    const serialized = serializeCheckContext(original);
    const copied = JSON.parse(JSON.stringify(serialized));
    const restored = restoreCheckContext(copied, original.signal);
    expect(restored.changeSet.containsAddedLine("src/a.js", 2)).toBe(true);
    expect(restored.changeSet.containsAddedLine("src/a.js", 4)).toBe(false);
    expect(
      restored.policyForFile("formatting", "old.js", "baseline").settings.semi,
    ).toBe(false);
  });
  it.each(Object.keys(CHECK_METADATA))(
    "runs %s behind a real child boundary",
    async (id) => {
      const workerEntry = fileURLToPath(
        new URL(
          "../../check-workers/data/fixtures/worker.mjs",
          import.meta.url,
        ),
      );
      const adapters = createManagedAdapters((request, options) =>
        runAnalyzerJob(request, { ...options, workerEntry }),
      );
      const adapter = adapters.find((adapter) => adapter.id === id)!;
      const input = context();
      const workerPid =
        adapter.output === "observations"
          ? Number(
              (await adapter.collect(input)).targetObservations[0]!.identity,
            )
          : Number((await adapter.check(input)).findings[0]!.id);
      expect(workerPid).toBeGreaterThan(0);
      expect(workerPid).not.toBe(process.pid);
      if (adapter.planFixes)
        expect(await adapter.planFixes(input, [])).toEqual([]);
    },
  );
});
