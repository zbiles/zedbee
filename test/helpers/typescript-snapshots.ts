import { programObservations } from "../../src/features/types/domain/collect-side.js";
import { createSnapshotProgram } from "../../src/core/checks/compiler/host/compiler-host.js";
import { TYPESCRIPT_SOURCE } from "../../src/core/checks/compiler/paths.js";
import type { Observation } from "../../src/core/findings/types.js";

export interface InMemoryTypescriptSnapshots {
  readonly baseline: Readonly<Record<string, string>>;
  readonly target: Readonly<Record<string, string>>;
  readonly live?: Readonly<Record<string, string>>;
}

/** Compares two sets of files held in memory, so tests need no fixtures on disk. */
export async function analyzeTypescriptSnapshots(
  snapshots: InMemoryTypescriptSnapshots,
): Promise<readonly Observation[]> {
  const analyze = (
    files: Readonly<Record<string, string>>,
  ): readonly Observation[] => {
    const rootNames = Object.keys(files).filter((path) =>
      TYPESCRIPT_SOURCE.test(path),
    );
    const { programs } = createSnapshotProgram({
      repositoryRoot: process.cwd(),
      files,
      rootNames,
      options: { strict: true },
    });
    return programObservations(programs, process.cwd(), process.cwd());
  };
  const baseline = new Map(
    analyze(snapshots.baseline).map((item) => [item.identity, item]),
  );
  return Object.freeze(
    analyze(snapshots.target).filter((item) => !baseline.has(item.identity)),
  );
}
