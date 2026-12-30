import { isSnapshotRegression } from "../support/regression-limits.mjs";
import { GATED_SAMPLES, GIT_OBJECT_ID } from "./matrix-values.mjs";

const SHA256 = /^[a-f0-9]{64}$/u;

export interface BuildIdentity {
  root: string;
  dirty: string;
  commit: string;
  tree: string;
}

/** The part every measured row shares, whatever it measured. */
export interface GateSample {
  root: string;
  kind: string;
  count: number;
  scenario: string;
  sample: number;
  manifestHash: string;
}

/** The saved artifact as a gate reads it, before anything is trusted. */
export interface GateArtifact<Sample> {
  samples?: number;
  identities?: BuildIdentity[];
  selectedRevisions?: { baseline: string; candidate: string };
  results?: Sample[];
}

export function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Return the two measured builds once they prove clean, distinct and selected. */
export function requireBuilds(
  artifact: GateArtifact<unknown>,
): readonly [BuildIdentity, BuildIdentity] {
  const { selectedRevisions: selected } = artifact;
  const [baseline, candidate] = artifact.identities ?? [];
  if (
    artifact.identities?.length !== 2 ||
    !baseline ||
    !candidate ||
    !selected ||
    [baseline, candidate].some(
      (entry) =>
        typeof entry.root !== "string" ||
        !entry.root ||
        entry.dirty !== "" ||
        !GIT_OBJECT_ID.test(entry.commit) ||
        !GIT_OBJECT_ID.test(entry.tree),
    ) ||
    baseline.root === candidate.root ||
    baseline.commit === candidate.commit ||
    selected.baseline !== baseline.commit ||
    selected.candidate !== candidate.commit
  )
    throw new Error(
      "Benchmark builds are not clean and distinct or do not match selected revisions",
    );
  return [baseline, candidate];
}

export function hasOneFixture(rows: readonly GateSample[]): boolean {
  return (
    new Set(rows.map((row) => row.manifestHash)).size === 1 &&
    rows.every((row) => SHA256.test(row.manifestHash))
  );
}

/** One build's rows in sample order, with none missing or repeated. */
export function requireCompleteSamples<Sample extends GateSample>(
  rows: readonly Sample[],
  root: string,
): Sample[] {
  const selected = rows
    .filter((row) => row.root === root)
    .sort((a, b) => a.sample - b.sample);
  if (
    selected.length !== GATED_SAMPLES ||
    selected.some((row, index) => row.sample !== index)
  )
    throw new Error(
      "Missing or duplicated samples: invalid or incomplete evidence",
    );
  return selected;
}

/** The label of each measurement whose slowdown passes the limit. */
export function findSlowdowns<Key extends string>(
  baseline: Record<NoInfer<Key>, number>,
  candidate: Record<NoInfer<Key>, number>,
  labels: Record<Key, string>,
): string[] {
  return (Object.keys(labels) as Key[])
    .filter((key) => isSnapshotRegression(baseline[key], candidate[key]))
    .map((key) => labels[key]);
}
