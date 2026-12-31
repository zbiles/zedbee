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
  TextReplacement,
} from "../../../core/checks/contract/fix-candidate.js";

export interface ManagedEslintFixInput {
  readonly context: CheckRunContext;
  readonly checkId: "lint" | "reactCorrectness";
  readonly files: readonly string[];
  createEngine(files: readonly string[]): Pick<ESLint, "lintFiles">;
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
): TextReplacement | undefined {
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

interface LintedSource {
  readonly file: string;
  readonly source: string;
  readonly canonicalRoot: string;
  readonly messages: readonly Linter.LintMessage[];
}

/** Lints files of the target snapshot, keeping the text each result is about. */
async function lintSources({
  context,
  files: requested,
  createEngine,
}: ManagedEslintFixInput): Promise<readonly LintedSource[]> {
  context.signal.throwIfAborted();
  const canonicalRoot = await canonicalizeSnapshotRoot(
    context.snapshots.targetDir,
  );
  if (canonicalRoot !== context.targetInspection.snapshotRoot) {
    throw new Error("Managed ESLint fix planning failed.");
  }
  const files = [...new Set(requested)].sort(compareCodeUnits);
  if (files.length === 0) return [];
  const registry =
    capturedSourceRegistry(canonicalRoot, files) ??
    (await captureSnapshotRegistry(canonicalRoot));
  const results = await createEngine(Object.freeze(files)).lintFiles(files);
  context.signal.throwIfAborted();
  const linted: LintedSource[] = [];
  for (const { file, result } of validatedBatchResults(
    canonicalRoot,
    files,
    results,
  )) {
    context.signal.throwIfAborted();
    if (!Array.isArray(result.messages)) {
      throw new TypeError("ESLint returned invalid message metadata");
    }
    const source = await readContainedFile(registry, file);
    linted.push({ file, source, canonicalRoot, messages: result.messages });
  }
  return linted;
}

/** Every fix the rules offer, whether or not its finding was reported. */
export async function offeredFixes(
  input: ManagedEslintFixInput,
): Promise<ReadonlyMap<string, readonly TextReplacement[]>> {
  return new Map(
    (await lintSources(input)).map(({ file, source, messages }) => [
      file,
      messages.flatMap((message) => exactFix(message, source) ?? []),
    ]),
  );
}

/**
 * Re-runs a managed ESLint group against only the target snapshot and preserves
 * only exact official ESLint fixes that correlate to current attributed findings.
 */
export async function planManagedEslintFixes(
  input: ManagedEslintFixInput,
  findings: readonly Finding[],
): Promise<readonly ExactFileFixCandidate[]> {
  const { checkId } = input;
  const reported = selectedFindings(findings, checkId);
  const candidates = (await lintSources(input)).flatMap(
    ({ file, source, canonicalRoot, messages }) => {
      const linted = { file, source, canonicalRoot, checkId, reported };
      const edits = messages.flatMap(
        (message) => plannedEdit(message, linted) ?? [],
      );
      return edits.length === 0
        ? []
        : [
            {
              kind: "exact-file" as const,
              checkId,
              file,
              baseSource: source,
              edits,
            },
          ];
    },
  );
  return sanitizeFixCandidatesOfKind(
    "exact-file",
    candidates.sort((left, right) => compareCodeUnits(left.file, right.file)),
    { checkId, findingIds: [...reported.keys()] },
    "Expected an exact-file ESLint fix candidate",
  );
}
