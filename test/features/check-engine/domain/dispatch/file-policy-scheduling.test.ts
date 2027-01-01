import { describe, expect, it } from "vitest";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type {
  AttributedCheckAdapter,
  ObservationCheckAdapter,
} from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { prettierAdapter } from "../../../../../src/features/formatting/domain/adapter.js";
import { lintAdapter } from "../../../../../src/features/lint/domain/lint-adapter.js";
import { duplicationAdapter } from "../../../../../src/features/duplication/domain/adapter.js";
import { createContext, completed, createAdapter } from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("runs a file-scoped check when one relevant workspace path remains enabled", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "off" },
      overrides: [
        { files: ["apps/web/src/**"], checks: { lint: "error" } },
        { files: ["apps/web/test/**"], checks: { lint: "off" } },
      ],
    });
    const context = createContext(config);
    const stagedPaths = ["apps/web/src/app.ts", "apps/web/test/app.test.ts"];
    context.changeSet = {
      files: new Map(
        stagedPaths.map((path) => [
          path,
          {
            path,
            status: "modified" as const,
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      ),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "apps/web"
          ? {
              ...workspace,
              sourceFiles: stagedPaths,
            }
          : workspace,
      ),
    };
    let runs = 0;

    const adapter: ObservationCheckAdapter = {
      ...lintAdapter,
      collect: async (runContext) => {
        runs += 1;
        return {
          checkId: "lint",
          target: runContext.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
    };
    const executions = await dispatchChecks([adapter], context);

    expect(runs).toBe(1);
    expect(
      executions.find(({ result }) => result.status === "completed")?.policy
        ?.severity,
    ).toBe("error");
  });

  it("does not schedule file-scoped lint when only the changed relevant path is off", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "off" },
      overrides: [{ files: ["src/enabled.js"], checks: { lint: "error" } }],
    });
    const context = createContext(config);
    const sourcePaths = ["src/enabled.js", "test/off.js"];
    const staged = {
      path: "test/off.js",
      status: "modified" as const,
      addedRanges: [{ start: 1, end: 1 }],
    };
    context.changeSet = {
      files: new Map([[staged.path, staged]]),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "."
          ? { ...workspace, sourceFiles: sourcePaths }
          : workspace,
      ),
    };
    let runs = 0;
    const adapter = createAdapter("lint", "project-analysis", async () => {
      runs += 1;
      return completed("lint");
    });

    const executions = await dispatchChecks([adapter], context);

    expect(runs).toBe(0);
    expect(executions).toEqual([
      expect.objectContaining({
        result: expect.objectContaining({
          checkId: "lint",
          status: "skipped",
          skipReason: "No applicable targets enabled by configuration",
        }),
      }),
    ]);
  });

  it("schedules an enabled matching always override without staged files", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { lint: "off" },
      overrides: [
        {
          files: ["src/enabled.js"],
          checks: { lint: { severity: "error", when: "always" } },
        },
      ],
    });
    const context = createContext(config);
    context.changeSet = {
      files: new Map(),
      isEmpty: true,
      containsAddedLine: () => false,
    };
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "."
          ? { ...workspace, sourceFiles: ["src/enabled.js"] }
          : workspace,
      ),
    };
    let runs = 0;
    const adapter: ObservationCheckAdapter = {
      ...lintAdapter,
      collect: async (runContext) => {
        runs += 1;
        return {
          checkId: "lint",
          target: runContext.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
    };

    const executions = await dispatchChecks([adapter], context);

    expect(runs).toBe(1);
    expect(executions).toHaveLength(1);
  });

  describe.each([
    "types",
    "duplication",
    "dependencyArchitecture",
    "deadCode",
    "vulnerabilities",
    "lint",
  ] as const)("%s over a whole workspace", (checkId) => {
    const run = async (
      overrides: NonNullable<Parameters<typeof resolveConfig>[0]>["overrides"],
    ) => {
      const context = createContext(
        resolveConfig({ schemaVersion: 2, profile: "thorough", overrides }),
      );
      const files = ["src/app.ts", "test/app.test.ts"];
      context.changeSet = {
        files: new Map(
          files.map((path) => [
            path,
            {
              path,
              status: "modified" as const,
              addedRanges: [{ start: 1, end: 1 }],
            },
          ]),
        ),
        isEmpty: false,
        containsAddedLine: () => true,
      };
      context.targetInspection = {
        ...context.targetInspection,
        workspaces: context.targetInspection.workspaces
          .filter(({ relativeRoot }) => relativeRoot === ".")
          .map((workspace) => ({ ...workspace, sourceFiles: files })),
      };
      const executions = await dispatchChecks(
        [
          {
            id: checkId,
            output: "observations",
            inspect: () =>
              Promise.resolve({
                applies: true,
                executionClass: "lightweight",
                requiresBaseline: false,
                targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
              }),
            collect: ({ target }) =>
              Promise.resolve({
                checkId,
                target,
                baselineObservations: [],
                targetObservations: [],
              }),
          } satisfies ObservationCheckAdapter,
        ],
        context,
      );
      return executions.map(({ result, policy }) => [
        result.status,
        policy?.severity,
      ]);
    };

    it.each(["off", "warn"] as const)(
      "still blocks when only the tests are set to %s",
      async (severity) => {
        expect(
          await run([{ files: ["test/**"], checks: { [checkId]: severity } }]),
        ).toEqual([["completed", "error"]]);
      },
    );

    it("is skipped when every file turns it off", async () => {
      expect(
        await run([{ files: ["**"], checks: { [checkId]: "off" } }]),
      ).toEqual([["skipped", undefined]]);
    });
  });

  it("keeps duplication scheduling workspace-wide for mixed file overrides", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { duplication: "off" },
      overrides: [
        { files: ["src/**"], checks: { duplication: "error" } },
        { files: ["test/**"], checks: { duplication: "off" } },
      ],
    });
    const context = createContext(config);
    const stagedPaths = ["src/app.ts", "test/app.test.ts"];
    context.changeSet = {
      files: new Map(
        stagedPaths.map((path) => [
          path,
          {
            path,
            status: "modified" as const,
            addedRanges: [{ start: 1, end: 1 }],
          },
        ]),
      ),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "."
          ? { ...workspace, sourceFiles: stagedPaths }
          : workspace,
      ),
    };
    let runs = 0;
    const adapter: ObservationCheckAdapter = {
      ...duplicationAdapter,
      collect: async (runContext) => {
        runs += 1;
        return {
          checkId: "duplication",
          target: runContext.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
    };

    const executions = await dispatchChecks([adapter], context);

    expect(runs).toBe(1);
    expect(
      executions.find(({ result }) => result.status === "completed")?.policy
        ?.severity,
    ).toBe("error");
  });

  it("runs formatting when a supported staged Markdown path is enabled by override", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "off" },
      overrides: [{ files: ["docs/**"], checks: { formatting: "error" } }],
    });
    const context = createContext(config);
    const staged = {
      path: "docs/guide.md",
      status: "modified" as const,
      addedRanges: [{ start: 1, end: 1 }],
    };
    context.changeSet = {
      files: new Map([[staged.path, staged]]),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    let runs = 0;
    const adapter: AttributedCheckAdapter = {
      ...prettierAdapter,
      check: async () => {
        runs += 1;
        return completed("formatting");
      },
    };

    const executions = await dispatchChecks([adapter], context);

    expect(runs).toBe(1);
    expect(executions[0]?.policy?.severity).toBe("error");
  });

  it("does not schedule formatting for an enabled unsupported staged path", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "off" },
      overrides: [{ files: ["images/**"], checks: { formatting: "error" } }],
    });
    const context = createContext(config);
    const files = [
      {
        path: "src/app.ts",
        status: "modified" as const,
        addedRanges: [{ start: 1, end: 1 }],
      },
      {
        path: "images/logo.png",
        status: "modified" as const,
        addedRanges: [{ start: 1, end: 1 }],
      },
    ];
    context.changeSet = {
      files: new Map(files.map((file) => [file.path, file])),
      isEmpty: false,
      containsAddedLine: () => true,
    };
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "."
          ? { ...workspace, sourceFiles: ["src/app.ts"] }
          : workspace,
      ),
    };
    let runs = 0;
    const adapter: AttributedCheckAdapter = {
      ...prettierAdapter,
      check: async () => {
        runs += 1;
        return completed("formatting");
      },
    };

    const executions = await dispatchChecks([adapter], context);

    expect(runs).toBe(0);
    expect(executions).toEqual([
      expect.objectContaining({
        result: expect.objectContaining({
          checkId: "formatting",
          status: "skipped",
          skipReason: "No applicable targets enabled by configuration",
        }),
      }),
    ]);
  });
});
