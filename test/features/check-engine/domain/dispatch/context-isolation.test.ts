import { describe, expect, it } from "vitest";
import type { CheckId } from "../../../../../src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import type {
  CheckExecutionResult,
  CheckRunContext,
  ObservationCheckAdapter,
} from "../../../../../src/core/checks/contract/adapter.js";
import { dispatchChecks } from "../../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { evaluatePolicy } from "../../../../../src/features/analysis/domain/policy.js";
import {
  createConfig,
  createContext,
  createAttributedAdapter,
} from "./dispatch-fixture.js";

describe("dispatchChecks", () => {
  it("gives inspect and collect exhaustive immutable copies while preserving authoritative policy and changes", async () => {
    const config = createConfig({ lint: "error" });
    const context = createContext(config);
    const authoritativeFile = {
      path: "src/value.ts",
      status: "modified" as const,
      addedRanges: [{ start: 3, end: 4 }],
    };
    context.changeSet = {
      files: new Map([[authoritativeFile.path, authoritativeFile]]),
      isEmpty: false,
      containsAddedLine: (file, line) =>
        file === authoritativeFile.path && line >= 3 && line <= 4,
    };
    context.targetInspection = {
      ...context.targetInspection,
      workspaces: context.targetInspection.workspaces.map((workspace) =>
        workspace.relativeRoot === "."
          ? {
              ...workspace,
              sourceFiles: [authoritativeFile.path],
              productionDependencies: ["runtime"],
              developmentDependencies: ["zedbee"],
            }
          : workspace,
      ),
    };
    const mutationFailures: string[] = [];
    const mutate = (phase: string, adapterContext: CheckRunContext) => {
      const workspace = adapterContext.targetInspection.workspaces.find(
        (entry) => entry.relativeRoot === ".",
      )!;
      expect(workspace.productionDependencies).toEqual(["runtime"]);
      expect(workspace.developmentDependencies).toEqual(["zedbee"]);
      expect(Object.isFrozen(workspace.productionDependencies)).toBe(true);
      expect(Object.isFrozen(workspace.developmentDependencies)).toBe(true);

      for (const [name, action] of [
        ["policy", () => (adapterContext.config.checks.lint.severity = "off")],
        [
          "files",
          () =>
            (
              adapterContext.changeSet.files as unknown as Map<string, unknown>
            ).clear(),
        ],
        [
          "range",
          () =>
            ((
              adapterContext.changeSet.files.get("src/value.ts")!
                .addedRanges[0] as {
                start: number;
              }
            ).start = 99),
        ],
        [
          "workspace",
          () =>
            (
              adapterContext.targetInspection.workspaces as unknown as unknown[]
            ).push({}),
        ],
      ] as const) {
        try {
          action();
        } catch {
          mutationFailures.push(`${phase}:${name}`);
        }
      }
    };
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async (inspectContext) => {
        mutate("inspect", inspectContext as CheckRunContext);
        return {
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        };
      },
      collect: async (runContext) => {
        mutate("collect", runContext);
        expect("cleanup" in runContext.snapshots).toBe(false);
        expect(runContext.changeSet.containsAddedLine("src/value.ts", 3)).toBe(
          true,
        );
        return {
          checkId: "lint",
          target: runContext.target,
          baselineObservations: [],
          targetObservations: [
            {
              check: "lint",
              rule: "repo-rule",
              identity: "repo-rule:new",
              severity: "info",
              message: "New repository issue",
            },
          ],
        };
      },
    };

    const results = await dispatchChecks([adapter], context);
    const decision = evaluatePolicy(results, config);

    expect(mutationFailures).toEqual([
      "inspect:policy",
      "inspect:files",
      "inspect:range",
      "inspect:workspace",
      "collect:policy",
      "collect:files",
      "collect:range",
      "collect:workspace",
    ]);
    expect(context.changeSet.files.get("src/value.ts")).toEqual(
      authoritativeFile,
    );
    expect(decision.outcome).toBe("blocked");
    expect(decision.results[0]?.findings[0]?.severity).toBe("error");
  });

  it("detaches and deeply freezes configuration before adapters receive it", async () => {
    const sourceOption = { allow: ["warn"] };
    const sourceExclusion = {
      files: ["generated/**"],
      checks: ["lint"] as const,
      reason: "Generated files are intentionally excluded.",
    };
    const resolved = resolveConfig({ schemaVersion: 2, profile: "fast" });
    const config = {
      ...resolved,
      exclusions: [sourceExclusion],
      checks: {
        ...resolved.checks,
        lint: {
          ...resolved.checks.lint,
          severity: "error" as const,
          rules: {
            ...resolved.checks.lint.rules,
            "no-console": ["warn", sourceOption] as const,
          },
        },
      },
    } satisfies ResolvedConfig;
    let adapterOption: { readonly allow: readonly string[] } | undefined;
    let adapterExclusion: ResolvedConfig["exclusions"][number] | undefined;
    const assertSnapshot = (adapterContext: CheckRunContext) => {
      const configuration = adapterContext.config.checks.lint.rules[
        "no-console"
      ] as readonly [string, { readonly allow: readonly string[] }];
      adapterOption = configuration[1];
      expect(configuration).not.toBe(config.checks.lint.rules["no-console"]);
      expect(adapterOption).not.toBe(sourceOption);
      expect(adapterOption.allow).not.toBe(sourceOption.allow);
      expect(Object.isFrozen(configuration)).toBe(true);
      expect(Object.isFrozen(adapterOption)).toBe(true);
      expect(Object.isFrozen(adapterOption.allow)).toBe(true);
      adapterExclusion = adapterContext.config.exclusions[0];
      expect(adapterExclusion).not.toBe(sourceExclusion);
      expect(adapterExclusion?.files).not.toBe(sourceExclusion.files);
      expect(adapterExclusion?.checks).not.toBe(sourceExclusion.checks);
      expect(Object.isFrozen(adapterContext.config.exclusions)).toBe(true);
      expect(Object.isFrozen(adapterExclusion)).toBe(true);
      expect(Object.isFrozen(adapterExclusion?.files)).toBe(true);
      expect(Object.isFrozen(adapterExclusion?.checks)).toBe(true);
    };
    const adapter: ObservationCheckAdapter = {
      id: "lint",
      output: "observations",
      inspect: async (inspectContext) => {
        assertSnapshot(inspectContext as CheckRunContext);
        return {
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        };
      },
      collect: async (runContext) => {
        assertSnapshot(runContext);
        return {
          checkId: "lint",
          target: runContext.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
    };

    await dispatchChecks([adapter], createContext(config));
    sourceOption.allow.push("error");
    sourceExclusion.files.push("later/**");

    expect(adapterOption?.allow).toEqual(["warn"]);
    expect(adapterExclusion?.files).toEqual(["generated/**"]);
  });

  it("passes adapters a detached frozen run policy and keeps the authoritative envelope", async () => {
    const targetConfig = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: "warn" },
      overrides: [{ files: ["apps/web/**"], checks: { formatting: "error" } }],
    });
    let adapterPolicy: CheckRunContext["policy"] | undefined;
    let adapterSettings: Readonly<{ singleQuote: boolean }> | undefined;
    let mutationRejected = false;
    let nestedMutationRejected = false;
    const adapter = createAttributedAdapter(
      async (context) => {
        adapterPolicy = context.policy;
        adapterSettings = (
          context.policy as CheckRunContext["config"]["checks"]["formatting"]
        ).settings;
        try {
          (context.policy as { severity: "off" | "warn" | "error" }).severity =
            "warn";
        } catch {
          mutationRejected = true;
        }
        try {
          (adapterSettings as { singleQuote: boolean }).singleQuote = true;
        } catch {
          nestedMutationRejected = true;
        }
        return {
          checkId: "formatting",
          status: "completed",
          durationMs: 0,
          findings: [
            {
              id: "web-format",
              check: "formatting",
              rule: "prettier",
              severity: "info",
              message: "Format web file",
              location: { file: "apps/web/value.ts", startLine: 1 },
              attribution: {
                kind: "range-overlap",
                staged: true,
                evidence: ["apps/web/value.ts:1"],
              },
            },
          ],
        };
      },
      [{ id: "web", kind: "workspace", relativeRoot: "apps/web" }],
    );

    const results = await dispatchChecks(
      [adapter],
      createContext(targetConfig),
    );
    const execution = results[0] as CheckExecutionResult;
    const decision = evaluatePolicy(results, targetConfig);

    expect(execution.policy).toMatchObject({ severity: "error" });
    expect(Object.isFrozen(execution.policy)).toBe(true);
    expect(Object.isFrozen(adapterPolicy)).toBe(true);
    expect(execution.policy).not.toBe(adapterPolicy);
    expect(adapterPolicy).toMatchObject({ severity: "error" });
    expect(adapterSettings).not.toBe(targetConfig.checks.formatting.settings);
    expect(Object.isFrozen(adapterSettings)).toBe(true);
    expect(mutationRejected).toBe(true);
    expect(nestedMutationRejected).toBe(true);
    expect(decision).toMatchObject({ outcome: "blocked", exitCode: 1 });
    expect(decision.results[0]?.findings[0]?.severity).toBe("error");
  });

  it("supports detached immutable custom override patches through inspection and collection", async () => {
    const sourceMetadata = { labels: ["repository"] };
    const overrideMetadata = { labels: ["override"] };
    const base = createConfig({ customPolicy: "error" });
    const customConfig = {
      ...base,
      checks: {
        ...base.checks,
        customPolicy: {
          severity: "error" as const,
          when: "relevant" as const,
          metadata: sourceMetadata,
        },
      },
      overrides: [
        {
          files: ["package.json"],
          checks: {
            customPolicy: {
              severity: "warn" as const,
              metadata: overrideMetadata,
            },
          },
        },
      ],
    } as unknown as ResolvedConfig;
    let inspections = 0;
    let collections = 0;
    const assertOverrideSnapshot = (context: CheckRunContext) => {
      const patch = context.config.overrides[0]?.checks[
        "customPolicy" as CheckId
      ] as unknown as {
        readonly metadata: { readonly labels: readonly string[] };
      };
      expect(patch.metadata).not.toBe(overrideMetadata);
      expect(patch.metadata.labels).not.toBe(overrideMetadata.labels);
      expect(Object.isFrozen(patch)).toBe(true);
      expect(Object.isFrozen(patch.metadata)).toBe(true);
      expect(Object.isFrozen(patch.metadata.labels)).toBe(true);
    };
    const adapter: ObservationCheckAdapter = {
      id: "customPolicy",
      output: "observations",
      inspect: async (context) => {
        inspections += 1;
        assertOverrideSnapshot(context as CheckRunContext);
        return {
          applies: true,
          executionClass: "lightweight",
          requiresBaseline: false,
          targets: [{ id: ".", kind: "repository", relativeRoot: "." }],
        };
      },
      collect: async (context) => {
        collections += 1;
        assertOverrideSnapshot(context);
        const policy = context.policy as unknown as {
          readonly severity: string;
          readonly metadata: { readonly labels: readonly string[] };
        };
        expect(policy).toMatchObject({ severity: "warn" });
        expect(policy.metadata).not.toBe(overrideMetadata);
        expect(policy.metadata.labels).not.toBe(overrideMetadata.labels);
        expect(Object.isFrozen(policy)).toBe(true);
        expect(Object.isFrozen(policy.metadata)).toBe(true);
        expect(Object.isFrozen(policy.metadata.labels)).toBe(true);
        return {
          checkId: "customPolicy",
          target: context.target,
          baselineObservations: [],
          targetObservations: [],
        };
      },
    };

    const results = await dispatchChecks(
      [adapter],
      createContext(customConfig),
    );
    sourceMetadata.labels.push("mutated");
    overrideMetadata.labels.push("mutated");

    expect(inspections).toBe(1);
    expect(collections).toBe(1);
    expect(results[0]?.result.status).toBe("completed");
  });
});
