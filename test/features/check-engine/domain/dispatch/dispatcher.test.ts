import { describe, expect, it } from "vitest";
import type {
  CheckAdapter,
  ObservationCheckAdapter,
} from "../../../../../src/core/checks/contract/adapter.js";
import {
  dispatchChecks,
  prepareCheckDispatch,
  executePreparedCheckDispatch,
} from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";
import {
  createConfig,
  createContext,
  completed,
  createAdapter,
  deferred,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("returns an incomplete result when an applicable adapter produces no targets", async () => {
    const adapter = createAdapter("lint", "lightweight", undefined, []);

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ lint: "error" })),
    );

    expect(results.map(({ result }) => result)).toEqual([
      expect.objectContaining({
        checkId: "lint",
        status: "incomplete",
        error: {
          code: "ADAPTER_TARGETS_MISSING",
          message:
            "Lint could not determine which selected targets to analyze.",
          remediation:
            "Check the selected paths and repository configuration, then retry.",
        },
      }),
    ]);
  });

  it("emits a complete sanitized lifecycle when target policy resolution fails", async () => {
    const events: ScanEvent[] = [];
    const adapter = createAdapter("types", "project-analysis", undefined, [
      {
        id: "unknown-target",
        kind: "workspace",
        relativeRoot: "missing/workspace",
      },
    ]);

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ types: "error" })),
      { onEvent: (event) => events.push(event) },
    );

    expect(events.map(({ type }) => type)).toEqual([
      "check-queued",
      "check-running",
      "check-completed",
    ]);
    expect(events.every(({ target }) => target === "unknown-target")).toBe(
      true,
    );
    expect(results.map(({ result }) => result)).toEqual([
      expect.objectContaining({
        checkId: "types",
        target: "unknown-target",
        status: "incomplete",
        error: {
          code: "TARGET_POLICY_FAILED",
          message: "TypeScript could not resolve policy for unknown-target.",
          remediation: "Check the target configuration and run zedbee doctor.",
        },
      }),
    ]);
  });

  it("says which settings a check cannot use together", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      overrides: [
        { files: ["**"], checks: { lint: { engine: "project" } } },
        { files: ["src/generated/**"], checks: { lint: "off" } },
      ],
    });
    const results = await dispatchChecks(
      [
        createAdapter("lint", "project-analysis", undefined, [
          { id: ".", kind: "repository", relativeRoot: "." },
        ]),
      ],
      createContext(config),
    );
    expect(results.map(({ result }) => result.error)).toEqual([
      {
        code: "TARGET_POLICY_FAILED",
        message:
          'Lint has settings that cannot be used. Project ESLint checks a whole workspace, so lint cannot be off for it or for some of its files. Remove the setting that turns lint off there, or select engine "managed".',
        remediation: "Correct .zedbeerc.jsonc, stage it, and try again.",
      },
    ]);
  });

  it("does not inspect disabled adapters", async () => {
    let inspections = 0;
    const adapter: CheckAdapter = {
      id: "disabled",
      output: "observations",
      inspect: async () => {
        inspections += 1;
        return {
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        };
      },
      collect: async (context) => ({
        checkId: "disabled",
        target: context.target,
        baselineObservations: [],
        targetObservations: [],
      }),
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ disabled: "off" })),
    );

    expect(inspections).toBe(0);
    expect(results).toEqual([]);
  });

  it("returns a skipped result when an enabled adapter is irrelevant", async () => {
    const adapter: CheckAdapter = {
      id: "irrelevant",
      output: "observations",
      inspect: async () => ({
        applies: false,
        reason: "No supported staged files",
      }),
      collect: async (context) => ({
        checkId: "irrelevant",
        target: context.target,
        baselineObservations: [],
        targetObservations: [],
      }),
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ irrelevant: "error" })),
    );

    expect(results.map(({ result }) => result)).toEqual([
      {
        checkId: "irrelevant",
        status: "skipped",
        durationMs: 0,
        findings: [],
        skipReason: "No supported staged files",
      },
    ]);
  });

  it("emits queued, running, and completed lifecycle events", async () => {
    const events: ScanEvent[] = [];
    let now = 10;
    const adapter = createAdapter("formatting", "lightweight");

    await dispatchChecks(
      [adapter],
      createContext(createConfig({ formatting: "error" })),
      {
        clock: () => now++,
        onEvent: (event) => events.push(event),
      },
    );

    expect(events.map((event) => event.type)).toEqual([
      "check-queued",
      "check-running",
      "check-completed",
    ]);
    expect(events.map((event) => event.checkId)).toEqual([
      "formatting",
      "formatting",
      "formatting",
    ]);
    expect(events.map((event) => event.timestamp)).toEqual([10, 11, 13]);
    expect(events.map((event) => event.target)).toEqual([".", ".", "."]);
    expect(events.at(-1)).toMatchObject({
      type: "check-completed",
      target: ".",
      result: { target: "." },
    });
  });

  it("expands one adapter into deterministic explicit workspace targets", async () => {
    const events: ScanEvent[] = [];
    const adapter = createAdapter(
      "types",
      "project-analysis",
      async (context) => completed(`types:${context.target.id}`),
      [
        {
          id: "packages/core",
          kind: "workspace",
          relativeRoot: "packages/core",
        },
        { id: "apps/web", kind: "workspace", relativeRoot: "apps/web" },
      ],
    );

    const results = await dispatchChecks(
      [adapter],
      createContext(createConfig({ types: "error" })),
      { onEvent: (event) => events.push(event) },
    );

    expect(results.map(({ result }) => result.target)).toEqual([
      "apps/web",
      "packages/core",
    ]);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "check-running",
        checkId: "types",
        target: "packages/core",
      }),
    );
  });

  it("returns results in deterministic check ID order instead of adapter or completion order", async () => {
    const firstRelease = deferred();
    const secondFinished = deferred();
    const first = createAdapter("zeta", "lightweight", async () => {
      await firstRelease.promise;
      return completed("zeta");
    });
    const second = createAdapter("alpha", "lightweight", async () => {
      secondFinished.resolve();
      return completed("alpha");
    });

    const resultPromise = dispatchChecks(
      [first, second],
      createContext(createConfig({ zeta: "error", alpha: "error" })),
    );
    await secondFinished.promise;
    firstRelease.resolve();

    expect((await resultPromise).map(({ result }) => result.checkId)).toEqual([
      "alpha",
      "zeta",
    ]);
  });
});

it("prepares adapter selection once without collecting until execution", async () => {
  const context = createContext(createConfig({ lint: "error" }));
  let inspections = 0;
  let collections = 0;
  const adapter: ObservationCheckAdapter = {
    id: "lint",
    output: "observations",
    async inspect() {
      inspections++;
      return {
        applies: true,
        executionClass: "project-analysis",
        requiresBaseline: true,
        targets: [{ id: ".", kind: "workspace", relativeRoot: "." }],
      };
    },
    async collect(run) {
      collections++;
      return {
        checkId: "lint",
        target: run.target,
        baselineObservations: [],
        targetObservations: [],
      };
    },
  };
  const plan = await prepareCheckDispatch([adapter], context);
  expect(plan.hasJobs).toBe(true);
  expect(inspections).toBe(1);
  expect(collections).toBe(0);
  const result = await executePreparedCheckDispatch(plan);
  expect(result[0]?.result.status).toBe("completed");
  expect(inspections).toBe(1);
  expect(collections).toBe(1);
});
