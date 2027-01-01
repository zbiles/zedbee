import { defined } from "../../../shared/defined.js";
import type {
  Attribution,
  Finding,
  FindingIdentity,
  FindingIdentityScope,
  Observation,
  SourceLocation,
} from "../types.js";
import { isCanonicalText } from "../../../shared/canonical-text.js";
import {
  findingIdentityFromSnapshot,
  fingerprintIdentity,
  fingerprintSnapshot,
  normalizeObservation,
} from "./fingerprint.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { NO_ATTRIBUTION } from "./no-attribution.js";
import { compareCodeUnits } from "../../../shared/compare.js";

interface ObservationComparisonEvidence {
  readonly changedPaths: readonly string[];
  readonly changedEntityIdentities: readonly string[];
  readonly repositoryDelta: boolean;
  readonly projectDelta?: boolean;
  /**
   * Whether a problem the old version lacks is new wherever it is in a changed
   * file, as when removing one line causes a problem reported on another.
   */
  readonly fileDelta?: boolean;
  readonly addedRanges?: readonly {
    readonly file: string;
    readonly start: number;
    readonly end: number;
  }[];
  readonly syntaxOwnership?: boolean;
}

interface NormalizedTarget {
  readonly fingerprint: string;
  readonly comparisonFingerprint: string;
  readonly observation: Observation;
  readonly identity: FindingIdentity;
  readonly location?: SourceLocation;
  readonly sortKey: string;
}

function comparisonFingerprint(observation: Observation): string {
  if (observation.comparisonIdentity !== undefined) {
    return JSON.stringify([
      observation.check,
      observation.rule,
      observation.comparisonIdentity,
    ]);
  }
  const fingerprint = fingerprintSnapshot(observation);
  return fingerprint;
}

function canonicalEntityIdentity(identity: string): string {
  if (!isCanonicalText(identity)) {
    throw new TypeError("Expected a canonical changed entity identity");
  }
  return identity;
}

function normalizeTarget(observation: Observation): NormalizedTarget {
  const snapshot = normalizeObservation(observation);
  const identity = findingIdentityFromSnapshot(snapshot);
  const fingerprint = fingerprintIdentity(identity);
  const pairedFingerprint =
    snapshot.comparisonIdentity === undefined
      ? fingerprint
      : comparisonFingerprint(snapshot);
  const location = snapshot.location;
  const sortKey = JSON.stringify([
    fingerprint,
    pairedFingerprint,
    snapshot.check,
    snapshot.rule,
    location?.file ?? "",
    location?.startLine ?? null,
    location?.startColumn ?? null,
    location?.endLine ?? null,
    location?.endColumn ?? null,
    snapshot.severity,
    snapshot.message,
    snapshot.remediation ?? "",
    snapshot.automaticFix === undefined
      ? ""
      : JSON.stringify(snapshot.automaticFix.command),
  ]);
  return {
    fingerprint,
    comparisonFingerprint: pairedFingerprint,
    observation: snapshot,
    identity,
    ...defined({ location }),
    sortKey,
  };
}

function baselineCounts(
  observations: readonly Observation[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const observation of observations) {
    const fingerprint = comparisonFingerprint(
      normalizeObservation(observation),
    );
    counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
  }
  return counts;
}

function locationEvidence(
  scope: Extract<FindingIdentityScope, { kind: "location" }>,
  changedPaths: ReadonlySet<string>,
  addedRanges: ReadonlyMap<string, readonly { start: number; end: number }[]>,
): string | undefined {
  const startLine = scope.startLine;
  if (startLine === undefined) {
    return changedPaths.has(scope.file)
      ? `changed-path:${scope.file}`
      : undefined;
  }
  const endLine = scope.endLine ?? startLine;
  const overlap = (addedRanges.get(scope.file) ?? []).find(
    (range) => startLine <= range.end && endLine >= range.start,
  );
  return overlap === undefined
    ? undefined
    : `staged-range:${scope.file}:${overlap.start}-${overlap.end}`;
}

interface ScopeChanges {
  readonly changedPaths: ReadonlySet<string>;
  readonly changedEntityIdentities: ReadonlySet<string>;
  readonly repositoryDelta: boolean;
  readonly addedRanges: ReadonlyMap<
    string,
    readonly { start: number; end: number }[]
  >;
}

function scopeEvidence(
  target: NormalizedTarget,
  {
    changedPaths,
    changedEntityIdentities,
    repositoryDelta,
    addedRanges,
  }: ScopeChanges,
): string | undefined {
  const scope = target.identity.scope;
  if (scope.kind === "location")
    return locationEvidence(scope, changedPaths, addedRanges);
  if (scope.kind === "entity") {
    const identity = target.observation.identity;
    return changedEntityIdentities.has(identity)
      ? `changed-entity:${identity}`
      : undefined;
  }
  return repositoryDelta ? "repository-delta" : undefined;
}

function attributionKind(
  scopeKind: FindingIdentityScope["kind"],
  reason: string,
  syntaxOwnership: boolean,
): Attribution["kind"] {
  if (scopeKind === "location" && reason.startsWith("staged-range:"))
    return "range-overlap";
  if (scopeKind === "entity" && syntaxOwnership) return "syntax-ownership";
  return "baseline-comparison";
}

function comparisonAttribution(
  target: NormalizedTarget,
  {
    syntaxOwnership,
    projectDelta,
    fileDelta,
    ...changes
  }: ScopeChanges & {
    readonly syntaxOwnership: boolean;
    readonly projectDelta: boolean;
    readonly fileDelta: boolean;
  },
): Attribution {
  const file = target.location?.file;
  const reason =
    scopeEvidence(target, changes) ??
    (fileDelta && file !== undefined && changes.changedPaths.has(file)
      ? `changed-path:${file}`
      : undefined) ??
    (projectDelta ? "project-delta" : undefined);
  if (reason === undefined) return NO_ATTRIBUTION;
  return {
    kind: attributionKind(target.identity.scope.kind, reason, syntaxOwnership),
    staged: true,
    evidence: [reason, `target-only:${target.fingerprint}`],
  };
}

function finding(target: NormalizedTarget, attribution: Attribution): Finding {
  const observation = target.observation;
  return {
    id: target.fingerprint,
    check: observation.check,
    rule: observation.rule,
    severity: observation.severity,
    message: observation.message,
    ...defined({
      location: target.location,
      remediation: observation.remediation,
      automaticFix: observation.automaticFix,
    }),
    attribution,
  };
}

export function compareObservationSets(
  baseline: readonly Observation[],
  target: readonly Observation[],
  evidence: ObservationComparisonEvidence,
): Finding[] {
  const changedPaths = new Set(
    evidence.changedPaths.map(normalizeRepositoryRelativePath),
  );
  const changedEntityIdentities = new Set(
    evidence.changedEntityIdentities.map(canonicalEntityIdentity),
  );
  const addedRanges = new Map<string, { start: number; end: number }[]>();
  for (const candidate of evidence.addedRanges ?? []) {
    const file = normalizeRepositoryRelativePath(candidate.file);
    if (
      !Number.isSafeInteger(candidate.start) ||
      !Number.isSafeInteger(candidate.end) ||
      candidate.start < 1 ||
      candidate.end < candidate.start
    ) {
      throw new TypeError("Expected a valid staged line range");
    }
    const ranges = addedRanges.get(file) ?? [];
    ranges.push({ start: candidate.start, end: candidate.end });
    addedRanges.set(file, ranges);
  }
  const comparable = {
    changedPaths,
    changedEntityIdentities,
    repositoryDelta: evidence.repositoryDelta,
    addedRanges,
  };
  const normalizedTargets = target
    .map(normalizeTarget)
    .map((normalized) => ({
      normalized,
      untouched: scopeEvidence(normalized, comparable) === undefined,
    }))
    // Of several equal problems, one the change did not touch is the old one.
    .sort(
      (left, right) =>
        Number(right.untouched) - Number(left.untouched) ||
        compareCodeUnits(left.normalized.sortKey, right.normalized.sortKey),
    );
  const remainingBaseline = baselineCounts(baseline);

  const findings = normalizedTargets.map(({ normalized }): Finding => {
    const remaining =
      remainingBaseline.get(normalized.comparisonFingerprint) ?? 0;
    if (remaining > 0) {
      remainingBaseline.set(normalized.comparisonFingerprint, remaining - 1);
      return finding(normalized, NO_ATTRIBUTION);
    }
    return finding(
      normalized,
      comparisonAttribution(normalized, {
        ...comparable,
        syntaxOwnership: evidence.syntaxOwnership === true,
        projectDelta: evidence.projectDelta === true,
        fileDelta: evidence.fileDelta === true,
      }),
    );
  });

  return findings.sort(
    (left, right) =>
      compareCodeUnits(left.id, right.id) ||
      compareCodeUnits(JSON.stringify(left), JSON.stringify(right)),
  );
}
