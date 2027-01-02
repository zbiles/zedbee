import { defined } from "../../../shared/defined.js";
import {
  type FilePolicyResolver,
  createFilePolicyResolver,
} from "../../../core/configuration/file-policy.js";
import type { PathExclusion } from "../../../core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import { readPartlyStagedPaths } from "../../../core/git/partial-staging.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { summarizeChanges } from "../../reports/index.js";
import { indexSourceIdentity } from "../contract/source-identity.js";
import { detectColdScanWorkload } from "./cold-scan-workload.js";
import { inspectUnsupportedEntries } from "./unsupported-inputs.js";
import { analyzeSession } from "./analyze.js";
import {
  appliedPathExclusionsForConfig,
  readSessionChangeSet,
  usesSplitChangeDiscovery,
} from "./changes.js";
import {
  bootstrapGitClient,
  createSessionGit,
  loadSessionConfig,
} from "./configuration.js";
import type { BaseComparison, SessionRun } from "./session-run.js";
import { buildSessionSnapshots } from "./snapshots.js";
import { addSplitLineRanges } from "./split-line-ranges.js";
import {
  unprintableNameFailures,
  withoutRemovedUnprintableNames,
} from "./unprintable-names.js";
import type {
  AnalysisSession,
  AnalysisSessionState,
  PreparedSource,
} from "./session.js";

async function emptySession(
  run: SessionRun,
  source: PreparedSource,
  baseComparison: BaseComparison | undefined,
): Promise<AnalysisSession> {
  const { options, dependencies, state } = run;
  if (baseComparison === undefined && options.resolveEmptyBaseline !== false) {
    run.enterPhase("baseline-resolution");
    state.source = indexSourceIdentity(
      options.workingTree,
      await dependencies.baselineForEmptyChange(source.git, options.signal),
    );
  }
  return { kind: "empty", ...source };
}

function recordPaths(
  state: AnalysisSessionState,
  changeSet: ChangeSet,
  policyForFile: FilePolicyResolver,
): void {
  state.appliedPathExclusions = appliedPathExclusionsForConfig(
    changeSet,
    policyForFile,
  );
  if (state.source.mode === "base")
    state.changedPaths = [...changeSet.files.values()]
      .map(({ path }) => path)
      .sort()
      .slice(0, 10);
}

async function recordPartlyStagedPaths(
  { state, signal }: SessionRun,
  { git, changeSet }: PreparedSource,
): Promise<void> {
  if (state.source.mode !== "index" || changeSet.isEmpty) return;
  try {
    const paths = await readPartlyStagedPaths(git, changeSet, signal);
    if (paths.length > 0) state.partlyStagedPaths = paths;
  } catch {
    // An optional working-tree notice must not change the scan outcome.
  }
}

async function announceColdScanReference(
  { options, dependencies, signal }: SessionRun,
  { git, config, changeSet }: PreparedSource,
  policyForFile: FilePolicyResolver,
): Promise<void> {
  if (
    options.showColdScanReference !== true ||
    options.mergeComparison ||
    options.baseRef !== undefined
  )
    return;
  try {
    const workload = await detectColdScanWorkload(
      git,
      changeSet,
      policyForFile,
      {
        signal,
        maxOutputBytes: config.git.maxOutputBytes ?? LIMITS.git.workloadBytes,
      },
    );
    if (workload !== undefined)
      options.onEvent?.({
        type: "scan-cold-reference",
        workload,
        checkId: "zedbee",
        target: ".",
        timestamp: dependencies.clock(),
      });
  } catch {
    // Advisory progress cannot change analysis.
  }
}

/** The settings to analyze with, leaving out files nothing could read. */
function readablePolicy(
  { config, changeSet }: PreparedSource,
  policyForFile: FilePolicyResolver,
  exclusion: PathExclusion | undefined,
) {
  if (exclusion === undefined) return { config, policyForFile };
  const readable = {
    ...config,
    exclusions: [...config.exclusions, exclusion],
  };
  return {
    config: readable,
    policyForFile: createFilePolicyResolver(readable, changeSet),
  };
}

export async function prepareSession(
  run: SessionRun,
): Promise<AnalysisSession> {
  const { options, dependencies, signal, state } = run;
  signal.throwIfAborted();
  run.enterPhase("configuration");
  const bootstrapGit = await bootstrapGitClient(run);
  const { config, baseComparison } = await loadSessionConfig(run, bootstrapGit);
  state.configuredPathExclusions = config.exclusions;
  const git = createSessionGit(run, config);
  const split = usesSplitChangeDiscovery(dependencies, baseComparison);
  const allChanges = await readSessionChangeSet(
    run,
    git,
    baseComparison,
    split,
  );
  const changeSet = withoutRemovedUnprintableNames(allChanges);
  const source: PreparedSource = { config, git, signal, changeSet };
  const nameFailures = unprintableNameFailures(changeSet);
  if (nameFailures.length > 0)
    return { kind: "unsupported", ...source, failures: nameFailures };
  const policyForFile = createFilePolicyResolver(config, changeSet);
  state.changedFileCount = allChanges.files.size;
  state.changeSummary = summarizeChanges(allChanges);
  recordPaths(state, changeSet, policyForFile);
  await recordPartlyStagedPaths(run, source);
  signal.throwIfAborted();
  if (changeSet.isEmpty) return emptySession(run, source, baseComparison);
  await announceColdScanReference(run, source, policyForFile);
  const snapshots = await buildSessionSnapshots(run, git, baseComparison);
  signal.throwIfAborted();
  const { failures, exclusion } = inspectUnsupportedEntries(
    snapshots.unsupportedEntries,
    {
      changedPaths: new Set(changeSet.files.keys()),
      policyForFile,
      mode: state.source.mode,
      ...defined({ checkIds: options.preflightCheckIds }),
    },
  );
  if (failures.length > 0 && exclusion === undefined)
    return { kind: "unsupported", ...source, failures };
  const input = {
    git,
    ...readablePolicy(source, policyForFile, exclusion),
    snapshots,
    changeSet: split
      ? await addSplitLineRanges(run, source, snapshots, baseComparison)
      : changeSet,
  };
  const session = await analyzeSession(run, input);
  return session.kind === "analyzed" ? { ...session, failures } : session;
}
