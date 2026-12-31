import { analyzableLockfiles } from "../../../core/project/lockfiles/select-lockfiles.js";
import {
  joinSnapshotReaders,
  settleSnapshotWork,
} from "../../../core/git/snapshot/work.js";
import {
  inspectManagedCheck,
  hasDependencyStateDelta,
} from "../../../core/checks/applicability/inspect-check.js";
import type {
  CheckObservationSet,
  CheckRunContext,
  InspectionContext,
  ObservationCheckAdapter,
} from "../../../core/checks/contract/adapter.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import { parseLockfileInventory } from "../../../core/project/lockfiles/parse-lockfile.js";
import {
  LockfileInventoryError,
  type LockfileInventoryErrorCode,
} from "../../../core/project/lockfiles/errors.js";
import type { DependencyInventory } from "../../../core/project/lockfiles/types.js";
import { normalizeOsvInventory } from "./normalize.js";
import { createOsvClient } from "./osv/client.js";
import { osvQueryKey } from "./osv/package-query.js";
import { OsvAnalysisError, OsvUnavailableError } from "./osv/errors.js";
import type { OsvClient, OsvPackageQuery } from "../contract/osv/types.js";
import type { ResolvedCheckPolicies } from "../../../core/configuration/resolved-config.js";

interface VulnerabilitiesAdapterDependencies {
  readonly parseInventory: typeof parseLockfileInventory;
  readonly client: OsvClient;
}

const defaults: VulnerabilitiesAdapterDependencies = {
  parseInventory: parseLockfileInventory,
  client: createOsvClient(),
};

async function inventoryFor(
  inspection: RepositoryInspection,
  parseInventory: typeof parseLockfileInventory,
): Promise<DependencyInventory> {
  const inventories = await joinSnapshotReaders(
    analyzableLockfiles(inspection.lockfiles).map((path) =>
      parseInventory(inspection, path),
    ),
  );
  return Object.freeze(inventories.flat());
}

function queryUnion(
  baseline: DependencyInventory,
  target: DependencyInventory,
): readonly OsvPackageQuery[] {
  const unique = new Map<string, OsvPackageQuery>();
  for (const inventory of [baseline, target]) {
    for (const dependency of inventory) {
      const key = osvQueryKey(dependency);
      if (unique.has(key)) continue;
      unique.set(
        key,
        Object.freeze({
          name: dependency.name,
          version: dependency.version,
          ecosystem: dependency.ecosystem,
        }),
      );
    }
  }
  return Object.freeze([...unique.values()]);
}

function inventoryRemediation(code: LockfileInventoryErrorCode): string {
  if (code === "LOCKFILE_VERSION_UNSUPPORTED") {
    return "Update Zedbee or regenerate the lockfile with a supported package-manager version.";
  }
  return "Regenerate the lockfile with the repository's package manager, stage it, and retry.";
}

function safeIncomplete(
  error: unknown,
  onUnavailable: "block" | "warn",
): CheckIncompleteError {
  if (error instanceof OsvUnavailableError) {
    return new CheckIncompleteError({
      code: error.code,
      message: error.message,
      remediation:
        "Retry the scan. To allow commits during an OSV outage, set checks.vulnerabilities.onUnavailable to warn.",
      disposition: onUnavailable,
    });
  }
  if (error instanceof LockfileInventoryError) {
    return new CheckIncompleteError({
      code: error.code,
      message: error.message,
      remediation: error.remediation ?? inventoryRemediation(error.code),
    });
  }
  if (error instanceof OsvAnalysisError) {
    return new CheckIncompleteError({
      code: error.code,
      message: error.message,
      remediation:
        "Retry the scan. If the response remains invalid, update Zedbee and run zedbee doctor.",
    });
  }
  return new CheckIncompleteError({
    code: "VULNERABILITY_ANALYSIS_FAILED",
    message: "Vulnerability analysis could not be completed safely.",
    remediation: "Run zedbee doctor, update Zedbee, and retry the scan.",
  });
}

export function createVulnerabilitiesAdapter(
  dependencies: VulnerabilitiesAdapterDependencies = defaults,
): ObservationCheckAdapter {
  return Object.freeze({
    id: "vulnerabilities",
    output: "observations" as const,
    inspect: (context: InspectionContext) =>
      inspectManagedCheck("vulnerabilities", context),
    async collect(context: CheckRunContext): Promise<CheckObservationSet> {
      try {
        const [baselineInventory, targetInventory] = await settleSnapshotWork(
          () =>
            inventoryFor(
              context.baselineInspection,
              dependencies.parseInventory,
            ),
          () =>
            inventoryFor(context.targetInspection, dependencies.parseInventory),
          { signal: context.signal },
        );
        const advisories = await dependencies.client.query(
          queryUnion(baselineInventory, targetInventory),
          context.signal,
        );
        return {
          checkId: "vulnerabilities",
          target: context.target,
          baselineObservations: normalizeOsvInventory(
            baselineInventory,
            advisories,
          ),
          targetObservations: normalizeOsvInventory(
            targetInventory,
            advisories,
          ),
          projectDelta: hasDependencyStateDelta(context),
        };
      } catch (error) {
        const policy =
          context.policy as ResolvedCheckPolicies["vulnerabilities"];
        throw safeIncomplete(error, policy.onUnavailable ?? "block");
      }
    },
  });
}

export const vulnerabilitiesAdapter = createVulnerabilitiesAdapter();
