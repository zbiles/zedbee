import { isRecord } from "../../../shared/is-record.js";
import { validatedBatchResults } from "./batch-results.js";
import type { ESLint, Linter } from "eslint";
import { fingerprintObservation } from "../../../core/findings/attribution/fingerprint.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { convertEslintMessage } from "./convert-message.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { BYTE_ORDER_MARK } from "../../../shared/utf8.js";
import type { Finding } from "../../../core/findings/types.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { capturedSourceRegistry } from "../../../core/files/source-capture.js";
import { sanitizeFixCandidatesOfKind } from "../../../core/checks/results/sanitize-fix-candidates.js";
import type {
  ExactFileFixCandidate,
  ExactFixEdit,
} from "../../../core/checks/contract/fix-candidate.js";

interface ManagedEslintFixInput {
  readonly context: CheckRunContext;
  readonly checkId: "lint" | "reactCorrectness";
  readonly files: readonly string[];
  createEngine(files: readonly string[]): Pick<ESLint, "lintFiles">;
}

interface ExactFix {
  readonly start: number;
  readonly end: number;
  readonly replacement: string;
}

function ownData(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) return undefined;
  return descriptor.value;
}

function validOffset(value: unknown, sourceLength: number): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= sourceLength
  );
}

function exactFix(
  message: Linter.LintMessage,
  source: string,
): ExactFix | undefined {
  const value = ownData(message, "fix");
  if (value === undefined) return undefined;
  if (!isRecord(value)) {
    return undefined;
  }
  const range = ownData(value, "range");
  const replacement = ownData(value, "text");
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    typeof replacement !== "string"
  ) {
    return undefined;
  }
  const start = ownData(range, "0");
  const end = ownData(range, "1");
  // ESLint leaves the mark out of the positions it reports.
  const skipped = source.startsWith(BYTE_ORDER_MARK) ? 1 : 0;
  const length = source.length - skipped;
  if (!validOffset(start, length) || !validOffset(end, length) || end < start)
    return undefined;
  return { start: start + skipped, end: end + skipped, replacement };
}

function selectedFindings(
  findings: readonly Finding[],
  checkId: ManagedEslintFixInput["checkId"],
): ReadonlyMap<string, Finding> {
  const selected = new Map<string, Finding>();
  for (const finding of findings) {
    if (finding.check !== checkId) continue;
    if (selected.has(finding.id)) {
      throw new TypeError("Expected selected findings to have unique IDs");
    }
    selected.set(finding.id, finding);
  }
  return selected;
}

interface LintedFile {
  readonly file: string;
  readonly source: string;
  readonly canonicalRoot: string;
  readonly checkId: ManagedEslintFixInput["checkId"];
  /** Selected findings by ID; only their fixes are planned. */
  readonly reported: ReadonlyMap<string, Finding>;
}

function plannedEdit(
  message: Linter.LintMessage,
  { file, source, canonicalRoot, checkId, reported }: LintedFile,
): ExactFixEdit | undefined {
  const observation = convertEslintMessage(
    file,
    message,
    canonicalRoot,
    checkId,
  );
  const findingId = fingerprintObservation(observation);
  const finding = reported.get(findingId);
  if (
    finding === undefined ||
    finding.rule !== observation.rule ||
    (finding.severity !== "warning" && finding.severity !== "error")
  ) {
    return undefined;
  }
  const fix = exactFix(message, source);
  if (fix === undefined) return undefined;
  return { findingId, severity: finding.severity, ...fix };
}

/**
 * Re-runs a managed ESLint group against only the target snapshot and preserves
 * only exact official ESLint fixes that correlate to current attributed findings.
 */
export async function planManagedEslintFixes(
  input: ManagedEslintFixInput,
  findings: readonly Finding[],
): Promise<readonly ExactFileFixCandidate[]> {
  const { context, checkId } = input;
  context.signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(
    context.snapshots.targetDir,
  );
  if (canonicalRoot !== context.targetInspection.snapshotRoot) {
    throw new Error("Managed ESLint fix planning failed.");
  }
  const files = [...new Set(input.files)].sort(compareCodeUnits);
  if (files.length === 0) return Object.freeze([]);
  const registry =
    capturedSourceRegistry(canonicalRoot, files) ??
    (await captureSnapshotRegistry(canonicalRoot));
  const reported = selectedFindings(findings, checkId);
  const sources = new Map<string, Promise<string>>();
  const sourceFor = (file: string): Promise<string> => {
    let source = sources.get(file);
    if (source === undefined) {
      source = readContainedFile(registry, file);
      sources.set(file, source);
    }
    return source;
  };
  const edits = new Map<
    string,
    { readonly source: string; readonly edits: ExactFixEdit[] }
  >();
  const engine = input.createEngine(Object.freeze(files));
  const results = await engine.lintFiles(files);
  context.signal.throwIfAborted();
  for (const { file, result } of validatedBatchResults(
    canonicalRoot,
    files,
    results,
  )) {
    context.signal.throwIfAborted();
    if (!Array.isArray(result.messages)) {
      throw new TypeError("ESLint returned invalid message metadata");
    }
    const source = await sourceFor(file);
    const linted = { file, source, canonicalRoot, checkId, reported };
    for (const message of result.messages) {
      const edit = plannedEdit(message, linted);
      if (edit === undefined) continue;
      const candidate = edits.get(file);
      if (candidate === undefined) edits.set(file, { source, edits: [edit] });
      else candidate.edits.push(edit);
    }
  }
  return sanitizeFixCandidatesOfKind(
    "exact-file",
    [...edits.entries()]
      .sort(([left], [right]) => compareCodeUnits(left, right))
      .map(([file, candidate]) => ({
        kind: "exact-file" as const,
        checkId,
        file,
        baseSource: candidate.source,
        edits: candidate.edits,
      })),
    {
      checkId,
      findingIds: [...reported.keys()],
    },
    "Expected an exact-file ESLint fix candidate",
  );
}
