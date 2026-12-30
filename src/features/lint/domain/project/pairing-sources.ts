import type { Observation } from "../../../../core/findings/types.js";
import { renamedPaths } from "../../../../core/findings/attribution/renamed-paths.js";
import { joinSnapshotReaders } from "../../../../core/git/snapshot/work.js";
import { canonicalizeSnapshotRoot } from "../../../../core/project/snapshot-root.js";
import { readContainedFile } from "../../../../core/project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../../core/project/capture-snapshot-registry.js";
import type { CheckRunContext } from "../../../../core/checks/contract/adapter.js";

async function readSources(
  root: string,
  files: readonly string[],
): Promise<Record<string, string>> {
  const sources: Record<string, string> = {};
  if (files.length === 0) return sources;
  const registry = await captureSnapshotRegistry(
    await canonicalizeSnapshotRoot(root),
    files,
  );
  const reads = await joinSnapshotReaders(
    files.map(async (file) => ({
      file,
      text: await readContainedFile(registry, file),
    })),
  );
  for (const { file, text } of reads) sources[file] = text;
  return sources;
}

type PairingSourcesInput = {
  readonly baselineDir: string;
  readonly targetDir: string;
  readonly baselineFiles: readonly string[];
  readonly targetFiles: readonly string[];
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
  readonly changeSet: CheckRunContext["changeSet"];
};

type PairingSourcesReader = (
  root: string,
  files: readonly string[],
) => Promise<Record<string, string>>;

/** Reads only sources needed to relocate an observation, including renames. */
export async function pairingSources(
  input: PairingSourcesInput,
  read: PairingSourcesReader = readSources,
) {
  if (
    input.baselineObservations.length === 0 ||
    input.targetObservations.length === 0
  )
    return { baseline: {}, target: {} };
  const renames = renamedPaths(input.changeSet.files);
  const baselineFiles = new Set(input.baselineFiles);
  const targetFiles = new Set(input.targetFiles);
  const targetLocations = new Set(
    input.targetObservations.map(({ location }) => location?.file),
  );
  const baselineNeeded = new Set<string>();
  const targetNeeded = new Set<string>();
  for (const { location } of input.baselineObservations) {
    if (location === undefined) continue;
    const file = location.file;
    const target = renames.get(file) ?? file;
    if (
      !baselineFiles.has(file) ||
      !targetFiles.has(target) ||
      !targetLocations.has(target)
    )
      continue;
    baselineNeeded.add(file);
    targetNeeded.add(target);
  }
  const [baseline, target] = await joinSnapshotReaders([
    read(input.baselineDir, [...baselineNeeded].sort()),
    read(input.targetDir, [...targetNeeded].sort()),
  ]);
  return { baseline: baseline!, target: target! };
}
