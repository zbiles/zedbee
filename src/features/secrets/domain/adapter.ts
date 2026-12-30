import { coverageEvidence } from "../../../core/findings/coverage-evidence.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { randomBytes } from "node:crypto";
import { lintSource } from "@secretlint/core";
import type { SecretLintCoreResult } from "@secretlint/types";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import type { Observation } from "../../../core/findings/types.js";
import { SECRET_LINT_CONFIG } from "../../../core/checks/results/secret-lint-config.js";
import { SecretContentError } from "./content-error.js";
import { collectSecretSourcePairs } from "./content.js";
import type { SecretTextSource } from "./read-text-source.js";
import { normalizeSecretlintMessages } from "./normalize.js";

interface SecretsAdapterDependencies {
  readonly lintSource: typeof lintSource;
  readonly comparisonKey: () => Uint8Array;
}

const defaults: SecretsAdapterDependencies = {
  lintSource,
  comparisonKey: () => randomBytes(32),
};

async function lintText(
  source: SecretTextSource,
  comparisonKey: Uint8Array,
  dependencies: SecretsAdapterDependencies,
): Promise<readonly Observation[]> {
  let result: SecretLintCoreResult | undefined = await dependencies.lintSource({
    source: {
      content: source.content,
      filePath: source.reportPath,
      contentType: "text",
    },
    options: {
      config: SECRET_LINT_CONFIG,
      maskSecrets: true,
      noPhysicFilePath: true,
    },
  });
  const observations = normalizeSecretlintMessages({
    messages: result.messages,
    source: source.content,
    reportPath: source.reportPath,
    identityPath: source.identityPath,
    comparisonKey,
  });
  result = undefined;
  return observations;
}

function safeIncomplete(error: unknown): CheckIncompleteError {
  if (error instanceof SecretContentError) {
    return new CheckIncompleteError({
      code: error.code,
      message: error.message,
      path: error.path,
      remediation: error.remediation,
    });
  }
  return new CheckIncompleteError({
    code: "SECRETLINT_ANALYSIS_FAILED",
    message: "Secret analysis could not be completed safely.",
    remediation: "Run zedbee doctor, update Zedbee, and retry the scan.",
  });
}

export function createSecretsAdapter(
  dependencies: SecretsAdapterDependencies = defaults,
): ObservationCheckAdapter {
  return Object.freeze({
    id: "secrets",
    output: "observations" as const,
    inspect: (context: InspectionContext) =>
      inspectManagedCheck("secrets", context),
    async collect(context: CheckRunContext): Promise<CheckObservationSet> {
      try {
        const pairs = await collectSecretSourcePairs(context);
        const comparisonKey = dependencies.comparisonKey();
        const baselineObservations: Observation[] = [];
        const targetObservations: Observation[] = [];
        for (const pair of pairs) {
          if (context.signal.aborted) {
            throw new Error("Secret analysis aborted");
          }
          if (pair.baseline !== undefined) {
            baselineObservations.push(
              ...(await lintText(pair.baseline, comparisonKey, dependencies)),
            );
          }
          if (pair.target !== undefined) {
            targetObservations.push(
              ...(await lintText(pair.target, comparisonKey, dependencies)),
            );
          }
        }
        return {
          checkId: "secrets",
          ...(context.baseComparison === true
            ? {
                coverageEvidence: coverageEvidence(
                  "selected",
                  pairs.flatMap((pair) =>
                    [pair.baseline?.reportPath, pair.target?.reportPath].filter(
                      (path): path is string => path !== undefined,
                    ),
                  ),
                ),
              }
            : {}),
          target: context.target,
          baselineObservations: Object.freeze(baselineObservations),
          targetObservations: Object.freeze(targetObservations),
        };
      } catch (error) {
        throw safeIncomplete(error);
      }
    },
  });
}

export const secretsAdapter = createSecretsAdapter();
