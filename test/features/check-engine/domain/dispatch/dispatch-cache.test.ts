import { describe, expect, it, vi } from "vitest";
import * as engineIdentity from "../../../../../src/core/checks/contract/engine-identity.js";
import type {
  CheckRunContext,
  ObservationCheckAdapter,
} from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import {
  createConfig,
  createContext,
  createAdapter,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it.each([
    [false, false],
    [true, false],
    [true, true],
  ])(
    "checks cache privacy and coverage (cache hit=%s, base=%s)",
    async (unsafeHit, baseComparison) => {
      const token = `ghp_${"A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"}`;
      const baseline = await createInspectionFixture();
      const target = await createInspectionFixture();
      await baseline.write("package.json", '{"name":"privacy"}');
      await target.write("package.json", '{"name":"privacy"}');
      await baseline.write("fixture.ts", "export {};\n");
      await target.write("fixture.ts", "export const value = 1;\n");
      const baseContext = createContext(
        createConfig({ reactCorrectness: "error", secrets: "off" }),
      );
      const context: CheckRunContext = {
        ...baseContext,
        baseComparison,
        target: { id: ".", kind: "workspace", relativeRoot: "." },
        snapshots: {
          ...baseContext.snapshots,
          baselineDir: baseline.root,
          targetDir: target.root,
        },
        baselineInspection: await inspectRepository(baseline.root),
        targetInspection: await inspectRepository(target.root),
      };
      const observations = {
        checkId: "reactCorrectness",
        target: context.target,
        ...(!unsafeHit
          ? {
              coverageEvidence: {
                kind: "selected" as const,
                paths: ["fixture.ts"],
                total: 1,
              },
            }
          : {}),
        projectDelta: true,
        baselineObservations: [],
        targetObservations: [
          {
            check: "reactCorrectness",
            rule: "fixture",
            identity: "fixture:repository",
            severity: "error" as const,
            message: `'${token}' is not defined.`,
          },
        ],
      };
      let collections = 0;
      const adapter: ObservationCheckAdapter = {
        id: "reactCorrectness",
        output: "observations",
        inspect: async () => ({
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [context.target],
        }),
        collect: async () => {
          collections += 1;
          return observations;
        },
      };
      const events: ScanEvent[] = [];
      const writes: unknown[] = [];
      const results = await dispatchChecks([adapter], context, {
        cacheEngineIdentity: () => "privacy-fixture",
        cache: {
          get: async () => (unsafeHit ? observations : undefined),
          set: async (_key, value) => {
            writes.push(value);
          },
        },
        onEvent: (event) => events.push(event),
      });
      expect(collections, JSON.stringify(results)).toBe(unsafeHit ? 0 : 1);
      expect(results[0]?.result.findings[0]?.message).toContain("diagnostic");
      expect(
        events.find(
          (event) =>
            event.type === "check-completed" &&
            event.result.findings.length === 1,
        ),
      ).toBeDefined();
      expect(JSON.stringify([results, events, writes])).not.toContain(token);
      expect(writes).toHaveLength(unsafeHit ? 0 : 1);
      expect(results[0]?.result.coverageEvidence).toEqual(
        unsafeHit
          ? baseComparison
            ? { kind: "cached", paths: [], total: 0 }
            : undefined
          : { kind: "selected", paths: ["fixture.ts"], total: 1 },
      );
      if (!unsafeHit) expect(writes[0]).not.toHaveProperty("coverageEvidence");
    },
  );

  it("avoids uncached default identity reads and reuses identities only within each dispatch", async () => {
    const identity = vi
      .spyOn(engineIdentity, "observationCacheEngineIdentity")
      .mockReturnValue(undefined);
    const targets = [".", "apps/web"].map((relativeRoot) => ({
      id: relativeRoot,
      kind: "workspace" as const,
      relativeRoot,
    }));
    const adapter = createAdapter(
      "structuralSecurity",
      "lightweight",
      undefined,
      targets,
    );
    const context = createContext(
      createConfig({ structuralSecurity: "error" }),
    );
    const cache = {
      async get() {
        return undefined;
      },
      async set() {},
    };
    try {
      await dispatchChecks([adapter], context);
      expect(identity).not.toHaveBeenCalled();
      await dispatchChecks([adapter], context, { cache });
      expect(identity).toHaveBeenCalledTimes(1);
      await dispatchChecks([adapter], context, { cache });
      expect(identity).toHaveBeenCalledTimes(2);
      const custom = vi.fn(() => undefined);
      await dispatchChecks([adapter], context, { cacheEngineIdentity: custom });
      expect(custom).toHaveBeenCalledTimes(2);
    } finally {
      identity.mockRestore();
    }
  });
});
