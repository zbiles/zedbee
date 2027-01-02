import { dirname } from "node:path";
import type {
  CheckAdapter,
  InspectionContext,
} from "../../../core/checks/contract/adapter.js";
import { executionClassFor } from "../../../core/checks/applicability/inspect-check.js";
import type { CheckApplicabilityDescription } from "../contract/description.js";
import { AnalysisSessionCleanupError } from "../../../core/git/snapshot/cleanup-failure.js";
import {
  inspectionContext,
  resolveInspectionPolicy,
  resolveScheduledTargetPolicy,
  DEFAULT_CHECK_ADAPTERS,
} from "../../check-engine/index.js";
import {
  formattingRequirements,
  ProjectPrettierFailureError,
  resolveProjectPrettierInstallation,
} from "../../formatting/index.js";
import {
  countUncheckedPythonFiles,
  createPythonAdapters,
  PYTHON_TARGET_ID,
  discoverPythonInstallation,
  type PythonInstallation,
  pythonChangedPaths,
} from "../../python/index.js";
import { projectWorkspaceComparison } from "../../../core/checks/contract/workspace-comparison.js";
import {
  createFilePolicyResolver,
  type FilePolicyResolver,
} from "../../../core/configuration/file-policy.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { discoverStagedChangeSet } from "../../../core/git/read-change-set.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import type { GitClient } from "../../../core/git/client.js";
import { buildSnapshotPair } from "../../../core/git/snapshot/build.js";
import {
  joinSnapshotReaders,
  settleSnapshotWork,
} from "../../../core/git/snapshot/work.js";
import { inspectRepository } from "../../../core/project/inspect-repository.js";
import { phaseFailure } from "../../analysis/index.js";

export interface SelectedCheckApplicability extends ReadonlyMap<
  CheckId,
  CheckApplicabilityDescription
> {
  /** Changed Python files no check covers, because the runtime is missing. */
  readonly uncheckedPythonFiles?: number;
  readonly selectedFormatting?: {
    readonly managed: boolean;
    readonly projects: readonly {
      projectRoot: string;
      version?: string;
      status: string;
    }[];
  };
}

/** The staged comparison every check is inspected against. */
interface ChecksInspection extends InspectionContext {
  readonly policyForFile: FilePolicyResolver;
}

type AdapterApplicability = Awaited<ReturnType<CheckAdapter["inspect"]>>;

/** Asks one adapter what it would check, using that check's own policy. */
async function inspectAdapter(
  inspection: ChecksInspection,
  adapter: CheckAdapter,
) {
  const { config } = inspection;
  const id = adapter.id as CheckId;
  const checkContext = projectWorkspaceComparison({ ...inspection }, id);
  const applicability = await adapter.inspect(
    inspectionContext(checkContext, id, resolveInspectionPolicy(config, id)),
  );
  return { id, checkContext, applicability };
}

/** Reports changed files that no project owns. */
function describeCoverage(applicability: AdapterApplicability) {
  return {
    ...(applicability.uncoveredPaths?.length
      ? {
          uncoveredPaths: applicability.uncoveredPaths,
          reason:
            "Changed sources without a discovered project owner require inspection.",
        }
      : applicability.unownedPaths?.length
        ? {
            reason: "Changed sources without a project owner will be skipped.",
          }
        : {}),
    ...(applicability.unownedPaths?.length
      ? { unownedPaths: applicability.unownedPaths }
      : {}),
  };
}

async function describeAdapterApplicability(
  inspection: ChecksInspection,
  adapter: CheckAdapter,
): Promise<readonly [CheckId, CheckApplicabilityDescription]> {
  const { config } = inspection;
  const { id, checkContext, applicability } = await inspectAdapter(
    inspection,
    adapter,
  );
  const targets = applicability.applies
    ? (
        await joinSnapshotReaders(
          applicability.targets.map(async (target) =>
            (await resolveScheduledTargetPolicy(config, {
              checkId: id,
              target,
              context: checkContext,
              policyForFile: checkContext.policyForFile,
            })) !== undefined
              ? target
              : undefined,
          ),
        )
      ).filter((target) => target !== undefined)
    : [];
  const coverage = describeCoverage(applicability);
  return [
    id,
    applicability.applies && targets.length > 0
      ? {
          applicable: true,
          targets: targets
            .map(({ id: targetId }) => targetId)
            .sort(compareCodeUnits),
          executionClass: applicability.executionClass,
          ...coverage,
        }
      : {
          applicable: false,
          targets: [],
          executionClass: executionClassFor(id),
          reason: applicability.applies
            ? "No applicable targets under the configured check policy"
            : applicability.reason,
          ...coverage,
        },
  ];
}

/** Adds one Python check's target to the applicability already selected. */
async function addPythonCheck(
  inspection: ChecksInspection,
  adapter: CheckAdapter,
  installation: Exclude<PythonInstallation, { readonly status: "absent" }>,
  selected: Map<CheckId, CheckApplicabilityDescription>,
): Promise<void> {
  const { config } = inspection;
  const { id, checkContext, applicability } = await inspectAdapter(
    inspection,
    adapter,
  );
  if (!applicability.applies) return;
  const scheduled = await Promise.all(
    applicability.targets.map((target) =>
      resolveScheduledTargetPolicy(config, {
        checkId: id,
        target,
        context: checkContext,
        policyForFile: checkContext.policyForFile,
      }),
    ),
  );
  if (!scheduled.some(Boolean)) return;
  const previous = selected.get(id)!;
  const targets = [...new Set([...previous.targets, PYTHON_TARGET_ID])].sort(
    compareCodeUnits,
  );
  selected.set(id, {
    ...previous,
    applicable: previous.applicable || installation.status === "available",
    targets,
    ...(installation.status === "broken"
      ? {
          incomplete: true,
          reason: `The Python runtime installation is incomplete. ${installation.reason}`,
        }
      : {
          reason: previous.applicable ? previous.reason : undefined,
        }),
  } as CheckApplicabilityDescription);
}

/** Adds the Python targets, and returns how many files have no runtime. */
async function addPythonApplicability(
  inspection: ChecksInspection,
  selected: Map<CheckId, CheckApplicabilityDescription>,
): Promise<number> {
  const paths = pythonChangedPaths(inspection.changeSet, "target");
  if (paths.length === 0) return 0;
  const installation = await discoverPythonInstallation(
    inspection.repositoryRoot,
  );
  if (installation.status === "absent")
    return countUncheckedPythonFiles(paths, inspection.policyForFile);
  try {
    for (const adapter of createPythonAdapters(async () => {
      throw new Error("Checks inspection cannot run analyzers");
    }))
      await addPythonCheck(inspection, adapter, installation, selected);
    return 0;
  } finally {
    if (installation.status === "available") await installation.cleanup();
  }
}

/** Finds which Prettier engines the changed files would use. */
async function inspectSelectedFormatting(
  inspection: ChecksInspection,
  targetDir: string,
): Promise<NonNullable<SelectedCheckApplicability["selectedFormatting"]>> {
  const { repositoryRoot, changeSet, targetInspection, policyForFile } =
    inspection;
  const requirements = formattingRequirements(
    targetInspection,
    policyForFile,
    [...changeSet.files.values()]
      .filter(({ status }) => status !== "deleted")
      .map(({ path }) => path),
  );
  const projects = await Promise.all(
    requirements.projectRoots.map(async (projectRoot) => {
      try {
        const installation = await resolveProjectPrettierInstallation(
          repositoryRoot,
          projectRoot,
          targetDir,
        );
        return {
          projectRoot,
          version: installation.version,
          status: "available",
        };
      } catch (error) {
        return {
          projectRoot,
          status:
            error instanceof ProjectPrettierFailureError
              ? error.code === "PROJECT_PRETTIER_VERSION_UNSUPPORTED"
                ? "unsupported"
                : "missing"
              : "unavailable",
        };
      }
    }),
  );
  return { managed: requirements.managed, projects };
}

async function inspectSnapshots(
  repositoryRoot: string,
  config: ResolvedConfig,
  changeSet: ChangeSet,
  snapshots: Awaited<ReturnType<typeof buildSnapshotPair>>,
): Promise<SelectedCheckApplicability> {
  const [baselineInspection, targetInspection] = await settleSnapshotWork(
    () =>
      inspectRepository(snapshots.baselineDir, {
        repairedRoot: snapshots.targetDir,
      }),
    () =>
      inspectRepository(snapshots.targetDir, {
        previousRoot: snapshots.baselineDir,
      }),
  );
  const inspection: ChecksInspection = {
    repositoryRoot,
    changeSet,
    config,
    baselineInspection,
    targetInspection,
    policyForFile: createFilePolicyResolver(config, changeSet),
  };
  const entries = await joinSnapshotReaders(
    DEFAULT_CHECK_ADAPTERS.map((adapter: CheckAdapter) =>
      describeAdapterApplicability(inspection, adapter),
    ),
  );
  const selected = new Map<CheckId, CheckApplicabilityDescription>(entries);
  const uncheckedPythonFiles = await addPythonApplicability(
    inspection,
    selected,
  );
  return Object.assign(selected, {
    uncheckedPythonFiles,
    selectedFormatting: await inspectSelectedFormatting(
      inspection,
      snapshots.targetDir,
    ),
  });
}

export async function inspectConfiguredChecks(
  repositoryRoot: string,
  config: ResolvedConfig,
  git: GitClient,
): Promise<SelectedCheckApplicability> {
  const changeSet = await discoverStagedChangeSet(git);
  const snapshots = await buildSnapshotPair(repositoryRoot, git);
  let primaryFailure:
    | { cause: unknown; primaryFailure: ReturnType<typeof phaseFailure> }
    | undefined;
  try {
    return await inspectSnapshots(repositoryRoot, config, changeSet, snapshots);
  } catch (error) {
    primaryFailure = {
      cause: error,
      primaryFailure: phaseFailure(error, "target-inspection", "index"),
    };
    throw error;
  } finally {
    try {
      await snapshots.cleanup();
    } catch {
      throw new AnalysisSessionCleanupError(
        dirname(snapshots.targetDir),
        primaryFailure,
      );
    }
  }
}
