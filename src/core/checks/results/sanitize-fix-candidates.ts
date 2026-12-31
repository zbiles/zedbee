import { isRecord } from "../../../shared/is-record.js";
import {
  isExactFixCheck,
  isFormatFixCheck,
} from "../../catalog/fixable-checks.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { displayLabel } from "../../../shared/display-text.js";
import {
  formattingSettingsSchema,
  type FormattingSettings,
} from "../../configuration/checks/formatting.js";
import type { FormattingFixSelection } from "../contract/project-prettier.js";
import type {
  CheckFixCandidate,
  ExactFileFixCandidate,
  ExactFixEdit,
  FormatFileFixCandidate,
  TextReplacement,
  WorkingTextFixes,
} from "../contract/fix-candidate.js";

const SHA256 = /^[0-9a-f]{64}$/u;

type CandidateRecord = Record<PropertyKey, unknown>;

interface FixCandidateScope {
  readonly checkId: string;
  readonly findingIds: readonly string[];
}

function record(value: unknown, field: string): CandidateRecord {
  if (!isRecord(value)) {
    throw new TypeError(`Expected ${field} to be an object`);
  }
  return value as CandidateRecord;
}

function ownData(record: CandidateRecord, field: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, field);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError(`Expected ${field} to be an own data property`);
  }
  return descriptor.value;
}

function ownArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new TypeError(`Expected ${field} to be an array`);
  }
  const items: unknown[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined || !("value" in descriptor)) {
      throw new TypeError(`Expected ${field} to contain own data values`);
    }
    items.push(descriptor.value);
  }
  return items;
}

function safeOffset(
  value: unknown,
  field: string,
  sourceLength: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > sourceLength
  ) {
    throw new TypeError(`Expected ${field} to be a safe source offset`);
  }
  return value;
}

function severity(value: unknown, field: string): "warning" | "error" {
  if (value !== "warning" && value !== "error") {
    throw new TypeError(`Expected ${field} to be warning or error`);
  }
  return value;
}

function freeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor !== undefined && "value" in descriptor) {
      freeze(descriptor.value);
    }
  }
  return Object.freeze(value);
}

function sanitizeReplacement(
  input: CandidateRecord,
  sourceLength: number,
): TextReplacement {
  const start = safeOffset(ownData(input, "start"), "fix start", sourceLength);
  const end = safeOffset(ownData(input, "end"), "fix end", sourceLength);
  if (end < start) {
    throw new TypeError("Expected fix end to follow fix start");
  }
  const replacement = ownData(input, "replacement");
  if (typeof replacement !== "string") {
    throw new TypeError("Expected fix replacement to be source text");
  }
  return { start, end, replacement };
}

function sanitizeEdit(value: unknown, sourceLength: number): ExactFixEdit {
  const input = record(value, "exact-file edit");
  return {
    findingId: displayLabel(ownData(input, "findingId"), "fix finding id"),
    severity: severity(ownData(input, "severity"), "fix severity"),
    ...sanitizeReplacement(input, sourceLength),
  };
}

function sanitizeWorking(value: unknown): WorkingTextFixes {
  const input = record(value, "working text fixes");
  const sha256 = ownData(input, "sha256");
  if (typeof sha256 !== "string" || !SHA256.test(sha256))
    throw new TypeError("Expected a working text digest");
  const fixes = ownArray(ownData(input, "fixes"), "working text fixes").map(
    (fix) =>
      sanitizeReplacement(
        record(fix, "working text fix"),
        Number.MAX_SAFE_INTEGER,
      ),
  );
  return { sha256, fixes };
}

function compareEdits(left: ExactFixEdit, right: ExactFixEdit): number {
  return (
    left.start - right.start ||
    left.end - right.end ||
    compareCodeUnits(left.findingId, right.findingId) ||
    compareCodeUnits(left.severity, right.severity) ||
    compareCodeUnits(left.replacement, right.replacement)
  );
}

function sanitizeExactCandidate(input: CandidateRecord): ExactFileFixCandidate {
  const checkId = ownData(input, "checkId");
  if (!isExactFixCheck(checkId)) {
    throw new TypeError("Expected an exact-file fixable check id");
  }
  const file = normalizeRepositoryRelativePath(
    ownData(input, "file") as string,
  );
  const baseSource = ownData(input, "baseSource");
  if (typeof baseSource !== "string") {
    throw new TypeError("Expected exact-file base source text");
  }
  const edits = ownArray(ownData(input, "edits"), "exact-file edits")
    .map((edit) => sanitizeEdit(edit, baseSource.length))
    .sort(compareEdits);
  if (edits.length === 0) {
    throw new TypeError("Expected an exact-file candidate to contain edits");
  }
  for (let index = 1; index < edits.length; index += 1) {
    if ((edits[index - 1]?.end ?? 0) > (edits[index]?.start ?? 0)) {
      throw new TypeError("Expected exact-file edits not to overlap");
    }
  }
  return freeze({
    kind: "exact-file",
    checkId,
    file,
    baseSource,
    edits,
    ...(Object.hasOwn(input, "working")
      ? { working: sanitizeWorking(ownData(input, "working")) }
      : {}),
  });
}

function sanitizeSettings(value: unknown): Readonly<FormattingSettings> {
  const input = record(value, "format-file settings");
  const fields = Object.fromEntries(
    Object.keys(formattingSettingsSchema.shape).map((key) => [
      key,
      ownData(input, key),
    ]),
  );
  return freeze(formattingSettingsSchema.parse(fields));
}

function sanitizeSelection(value: unknown): FormattingFixSelection {
  const input = record(value, "format selection");
  const engine = ownData(input, "engine");
  if (engine === "managed") {
    return freeze({
      engine: "managed",
      settings: sanitizeSettings(ownData(input, "settings")),
    });
  }
  if (engine === "project") {
    const rawProjectRoot = ownData(input, "projectRoot");
    const projectRoot =
      rawProjectRoot === "."
        ? "."
        : normalizeRepositoryRelativePath(rawProjectRoot as string);
    const installationIdentity = ownData(input, "installationIdentity");
    const snapshotIdentity = ownData(input, "snapshotIdentity");
    if (
      typeof installationIdentity !== "string" ||
      !SHA256.test(installationIdentity) ||
      typeof snapshotIdentity !== "string" ||
      !SHA256.test(snapshotIdentity)
    ) {
      throw new TypeError("Expected validated project formatter identities");
    }
    return freeze({
      engine: "project",
      projectRoot,
      installationIdentity,
      snapshotIdentity,
    });
  }
  throw new TypeError("Expected a supported format selection engine");
}

function sanitizeFormatCandidate(
  input: CandidateRecord,
): FormatFileFixCandidate {
  if (!isFormatFixCheck(ownData(input, "checkId"))) {
    throw new TypeError("Expected a formatting check id");
  }
  const file = normalizeRepositoryRelativePath(
    ownData(input, "file") as string,
  );
  const findingIds = ownArray(
    ownData(input, "findingIds"),
    "format finding IDs",
  ).map((findingId) => displayLabel(findingId, "fix finding id"));
  const severities = ownArray(
    ownData(input, "severities"),
    "format severities",
  ).map((value) => severity(value, "fix severity"));
  if (findingIds.length === 0 || findingIds.length !== severities.length) {
    throw new TypeError("Expected matching format finding IDs and severities");
  }
  const settings = sanitizeSettings(ownData(input, "settings"));
  const hasSelection =
    Object.getOwnPropertyDescriptor(input, "selection") !== undefined;
  return freeze({
    kind: "format-file",
    checkId: "formatting",
    file,
    findingIds,
    severities,
    settings,
    ...(hasSelection
      ? {
          selection: sanitizeSelection(ownData(input, "selection")),
        }
      : {}),
  });
}

function snapshotScope(scope: FixCandidateScope): FixCandidateScope {
  const input = record(scope, "fix candidate scope");
  return freeze({
    checkId: displayLabel(ownData(input, "checkId"), "fix check id"),
    findingIds: ownArray(
      ownData(input, "findingIds"),
      "allowed fix finding IDs",
    ).map((findingId) => displayLabel(findingId, "allowed fix finding id")),
  });
}

function validateCandidateScope(
  candidate: CheckFixCandidate,
  checkId: string,
  allowedFindingIds: ReadonlySet<string>,
): CheckFixCandidate {
  if (candidate.checkId !== checkId) {
    throw new TypeError(
      "Expected fix candidate to belong to the dispatched check",
    );
  }
  const findingIds =
    candidate.kind === "exact-file"
      ? candidate.edits.map((edit) => edit.findingId)
      : candidate.findingIds;
  if (findingIds.some((findingId) => !allowedFindingIds.has(findingId))) {
    throw new TypeError(
      "Expected fix candidate findings to belong to the policy result",
    );
  }
  return candidate;
}

/**
 * Copies adapter-provided fix plans into immutable, non-display snapshots.
 * Source-bearing fields intentionally stay out of result and report contracts.
 */
export function sanitizeFixCandidates(
  candidates: readonly unknown[],
  scope: FixCandidateScope,
): readonly CheckFixCandidate[] {
  const snapshot = snapshotScope(scope);
  const allowedFindingIds: ReadonlySet<string> = new Set(snapshot.findingIds);
  return freeze(
    ownArray(candidates, "fix candidates").map((candidate) => {
      const input = record(candidate, "fix candidate");
      const kind = ownData(input, "kind");
      if (kind === "exact-file") {
        return validateCandidateScope(
          sanitizeExactCandidate(input),
          snapshot.checkId,
          allowedFindingIds,
        );
      }
      if (kind === "format-file") {
        return validateCandidateScope(
          sanitizeFormatCandidate(input),
          snapshot.checkId,
          allowedFindingIds,
        );
      }
      throw new TypeError("Expected a supported fix candidate kind");
    }),
  );
}

/** Sanitizes candidates and rejects any whose kind is not the expected one. */
export function sanitizeFixCandidatesOfKind<
  K extends CheckFixCandidate["kind"],
>(
  kind: K,
  candidates: readonly unknown[],
  scope: FixCandidateScope,
  message: string,
): readonly Extract<CheckFixCandidate, { kind: K }>[] {
  return Object.freeze(
    sanitizeFixCandidates(candidates, scope).map((candidate) => {
      if (candidate.kind !== kind) throw new TypeError(message);
      return candidate as Extract<CheckFixCandidate, { kind: K }>;
    }),
  );
}
