import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createObservationCacheKey } from "../../dist/features/check-engine/domain/cache-key/key.js";
import { observationCheckResult } from "../../dist/features/check-engine/domain/results/observation-result.js";
import { structuralSecurityAdapter } from "../../dist/features/structural-security/domain/adapter.js";
import { createFilePolicyResolver } from "../../dist/core/configuration/file-policy.js";
import { resolveConfig } from "../../dist/core/configuration/profiles.js";
import { inspectRepository } from "../../dist/core/project/inspect-repository.js";
import { renderJson } from "../../dist/features/scan/domain/report/formats/json.js";
import { loadModule } from "../support/load-module.mjs";
import type { loadBenchmarkAdapters } from "./phase-adapters.mjs";

import type * as Fixture from "./phase-fixture.mjs";

const { writeFixture } = await loadModule<typeof Fixture>(
  import.meta.url,
  "./phase-fixture.mts",
);
const packageRoot = fileURLToPath(new URL("../..", import.meta.url));

export type Phase = () => Promise<void> | void;
type Phases = Record<string, Phase>;
type BenchmarkAdapters = Awaited<ReturnType<typeof loadBenchmarkAdapters>>;
type Inspection = Awaited<ReturnType<typeof inspectRepository>>;
type PhaseContext = Awaited<ReturnType<typeof createPhaseContext>>;

/** Mark every source file of the target as changed on its first two lines. */
function changeEverySourceFile(targetInspection: Inspection) {
  const sourceFiles = targetInspection.workspaces.flatMap(
    (workspace) => workspace.sourceFiles,
  );
  return {
    files: new Map(
      [...sourceFiles, "package-lock.json"].map((path) => [
        path,
        {
          path,
          status: "modified" as const,
          addedRanges: [{ start: 1, end: 2 }],
        },
      ]),
    ),
    isEmpty: false,
    containsAddedLine(file: string, line: number) {
      return (
        this.files
          .get(file)
          ?.addedRanges.some(
            (range) => line >= range.start && line <= range.end,
          ) ?? false
      );
    },
  };
}

async function writeAndInspect(fixture: Fixture.FixtureName, scratch: string) {
  const baselineRoot = join(scratch, fixture, "baseline");
  const targetRoot = join(scratch, fixture, "target");
  await mkdir(baselineRoot, { recursive: true });
  await mkdir(targetRoot, { recursive: true });
  await writeFixture(baselineRoot, fixture, 1);
  await writeFixture(targetRoot, fixture, 2);
  const [baselineInspection, targetInspection] = await Promise.all([
    inspectRepository(baselineRoot),
    inspectRepository(targetRoot),
  ]);
  return { baselineRoot, targetRoot, baselineInspection, targetInspection };
}

/** Prepare everything the phases reuse, so that none of it is timed. */
async function createPhaseContext(
  fixture: Fixture.FixtureName,
  scratch: string,
) {
  const { baselineRoot, targetRoot, baselineInspection, targetInspection } =
    await writeAndInspect(fixture, scratch);
  const changeSet = changeEverySourceFile(targetInspection);
  const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  const policyForFile = createFilePolicyResolver(config, changeSet);
  const inspectionContext = {
    repositoryRoot: packageRoot,
    changeSet,
    config,
    baselineInspection,
    targetInspection,
  };
  const applicability =
    await structuralSecurityAdapter.inspect(inspectionContext);
  if (!applicability.applies || applicability.targets.length === 0) {
    throw new Error("Benchmark fixture is not structurally analyzable.");
  }
  const target = applicability.targets[0]!;
  const runContext = {
    ...inspectionContext,
    snapshots: {
      baselineDir: baselineRoot,
      targetDir: targetRoot,
      baselineRef: "HEAD" as const,
      targetRef: "index" as const,
      unsupportedEntries: [],
    },
    target,
    policy: config.checks.structuralSecurity,
    policyForFile,
    signal: new AbortController().signal,
  };
  return { config, inspectionContext, runContext };
}

function passingReport(changedFileCount: number) {
  return {
    outcome: "pass" as const,
    exitCode: 0 as const,
    repositoryRoot: "<repository>",
    mode: "index" as const,
    baseline: "HEAD" as const,
    target: "index" as const,
    changedFileCount,
    startedAt: "2026-08-16T00:00:00.000Z",
    durationMs: 0,
    configuredPathExclusions: [],
    appliedPathExclusions: [],
    networkDisclosures: [],
    presentationPolicy: {
      terminalFindingLimit: 25,
      temporaryReportMaxAge: "24h",
      persistSourceExcerpts: false,
      agentGuidance: { opening: "", nextStep: "" },
    },
    summary: { passed: 1, warnings: 0, failed: 0, incomplete: 0, findings: [] },
    checks: [
      {
        checkId: "structuralSecurity",
        status: "completed" as const,
        durationMs: 0,
        findings: [],
      },
    ],
  };
}

async function corePhases(
  fixture: Fixture.FixtureName,
  { config, inspectionContext, runContext }: PhaseContext,
): Promise<Phases> {
  const { targetInspection, changeSet } = inspectionContext;
  const { target } = runContext;
  const { baselineDir: baselineRoot, targetDir: targetRoot } =
    runContext.snapshots;
  const observations = await structuralSecurityAdapter.collect(runContext);
  const report = passingReport(changeSet.files.size);
  return {
    snapshot: async () => {
      await createObservationCacheKey({
        checkId: "structuralSecurity",
        engineIdentity: "ast-grep@0.45.1+zedbee-structural-rules-v1",
        policy: config.checks.structuralSecurity,
        checkTarget: target,
        baselineRoot,
        targetRoot,
        mode: "index",
        baseline: "HEAD",
        target: "index",
        relevantConfig: {
          fixture,
          workspaces: targetInspection.workspaces.length,
        },
        nodeVersion: process.versions.node,
        platform: process.platform,
        arch: process.arch,
      });
    },
    inspection: async () => {
      await inspectRepository(targetRoot);
    },
    "adapter.structuralSecurity.collect": async () => {
      await structuralSecurityAdapter.collect(runContext);
    },
    attribution: async () => {
      await observationCheckResult(
        "structuralSecurity",
        observations,
        runContext,
        true,
      );
    },
    rendering: () => {
      renderJson(report);
    },
  };
}

/** One phase per check, run on every target the check applies to. */
async function adapterPhases(
  fixture: Fixture.FixtureName,
  { config, inspectionContext, runContext }: PhaseContext,
  adapters: BenchmarkAdapters,
): Promise<Phases> {
  const measured: Phases = {};
  for (const adapter of adapters) {
    const applicability = await adapter.inspect(inspectionContext);
    if (!applicability.applies) {
      throw new Error(
        `${fixture} benchmark does not exercise ${adapter.id}: ${applicability.reason}`,
      );
    }
    measured[`adapter.${adapter.id}.execute`] = async () => {
      for (const target of applicability.targets) {
        const adapterContext = {
          ...runContext,
          target,
          policy: config.checks[adapter.id as keyof typeof config.checks],
        };
        if (adapter.output === "observations") {
          await adapter.collect(adapterContext);
        } else {
          await adapter.check(adapterContext);
        }
      }
    };
  }
  return measured;
}

/** The phases to time for one fixture, ready to run repeatedly. */
export async function createPhases(
  fixture: Fixture.FixtureName,
  scratch: string,
  adapters: BenchmarkAdapters,
): Promise<Phases> {
  const context = await createPhaseContext(fixture, scratch);
  return {
    ...(await corePhases(fixture, context)),
    ...(fixture === "small"
      ? await adapterPhases(fixture, context, adapters)
      : {}),
  };
}
