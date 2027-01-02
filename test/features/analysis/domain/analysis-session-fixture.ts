import { evaluatePolicy } from "../../../../src/features/analysis/domain/policy.js";
import {
  buildFixPlan,
  type BuildFixPlanDependencies,
} from "../../../../src/features/fix/domain/build-plan.js";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import type { AnalysisSessionDependencies } from "../../../../src/features/analysis/domain/dependencies.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

export const configuration = {
  schemaVersion: 2,
  profile: "fast",
  checks: {
    formatting: "off",
    lint: "error",
    cyclomaticComplexity: "off",
    readabilityComplexity: "off",
    structuralSecurity: "off",
    reactCorrectness: "off",
    reactAccessibility: "off",
  },
  exclusions: [
    { files: ["excluded.ts"], checks: ["lint"], reason: "Generated fixture" },
  ],
};

export async function repositoryFixture() {
  const repository = await createGitRepository("zedbee-analysis-session-");
  await repository.write("package.json", '{"name":"fixture","private":true}\n');
  await repository.write(".zedbeerc.jsonc", JSON.stringify(configuration));
  await repository.write("value.ts", "export const value = 1;\n");
  await repository.commitAll("baseline");
  await repository.write("value.ts", "export const value = 2;\n");
  await repository.git(["add", "--", "value.ts"]);
  return repository;
}

export function fixDependencies(
  dependencies: AnalysisSessionDependencies,
): BuildFixPlanDependencies {
  return {
    captureIndexComparison: dependencies.captureIndexComparison,
    loadConfig: dependencies.loadIndexConfig,
    createGitClient: dependencies.createGitClient,
    readChangeSet: dependencies.readIndexChangeSet,
    discoverChangeSet: dependencies.discoverIndexChangeSet,
    addLineRanges: dependencies.addIndexLineRanges,
    buildSnapshots: dependencies.buildIndexSnapshots,
    inspectRepository: dependencies.inspectRepository,
    dispatch: dependencies.dispatch,
    adapters: dependencies.adapters,
    evaluate: evaluatePolicy,
    changedWorkingFiles: () => Promise.resolve(new Set()),
  };
}

export const consumers = ["scan", "fix"] as const;

export async function analyze(
  consumer: (typeof consumers)[number],
  root: string,
  dependencies: AnalysisSessionDependencies,
  signal?: AbortSignal,
) {
  const options = {
    repositoryRoot: root,
    ...(signal === undefined ? {} : { signal }),
  };
  if (consumer === "scan") {
    return runScan({
      ...options,
      cache: false,
      dependencies: {
        ...dependencies,
        evaluate: evaluatePolicy,
        now: () => new Date(),
      },
    });
  }
  return buildFixPlan({
    ...options,
    selectedChecks: ["lint"],
    dependencies: fixDependencies(dependencies),
  });
}
