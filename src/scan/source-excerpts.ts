import { LIMITS } from "../settings/limits.js";
import { sanitizeComparisonContext } from "../checks/project/comparison-context.js";
import { sanitizeCoverageEvidence } from "../findings/coverage-evidence.js";
import { sanitizeEslintAnalysis } from "../checks/results/sanitize-eslint-analysis.js";
import { sanitizeFormattingCoverage } from "../checks/results/sanitize-formatting.js";
import type { CheckResult, Finding, SourceExcerpt } from "../findings/types.js";
import { normalizeRepositoryRelativePath } from "../shared/repository-path.js";
import { readContainedLines } from "../project/read-json.js";
import {
  captureSnapshotRegistry,
  hasIgnoredDirectorySegment,
} from "../project/snapshot-registry.js";
import type { RepositoryInspection } from "../project/types.js";
import { sanitizeSourceLine } from "../shared/source-line.js";
import pLimit from "p-limit";

interface SecretRange {
  readonly startLine: number;
  readonly endLine: number;
}

function normalizedPath(file: string): string | undefined {
  try {
    return normalizeRepositoryRelativePath(file);
  } catch {
    return undefined;
  }
}

function cachedPathNormalizer(): (file: string) => string | undefined {
  const cache = new Map<string, string | undefined>();
  return (file) => {
    if (!cache.has(file)) cache.set(file, normalizedPath(file));
    return cache.get(file);
  };
}

function secretRange(
  finding: Finding,
): { readonly file: string; readonly range: SecretRange } | undefined {
  const location = finding.location;
  const startLine = location?.startLine;
  if (
    location === undefined ||
    startLine === undefined ||
    !Number.isSafeInteger(startLine) ||
    startLine < 1
  ) {
    return undefined;
  }
  const file = normalizedPath(location.file);
  if (file === undefined) return undefined;
  const endLine =
    Number.isSafeInteger(location.endLine) &&
    location.endLine !== undefined &&
    location.endLine >= startLine
      ? location.endLine
      : startLine;
  return { file, range: { startLine, endLine } };
}

function secretRangeIndex(
  checks: readonly CheckResult[],
): ReadonlyMap<string, readonly SecretRange[]> {
  const ranges = new Map<string, SecretRange[]>();
  for (const check of checks) {
    for (const finding of check.findings) {
      if (finding.check !== "secrets") continue;
      const secret = secretRange(finding);
      if (secret === undefined) continue;
      const fileRanges = ranges.get(secret.file) ?? [];
      fileRanges.push(secret.range);
      ranges.set(secret.file, fileRanges);
    }
  }
  return ranges;
}

function overlapsSecretLine(
  index: ReadonlyMap<string, readonly SecretRange[]>,
  normalize: (file: string) => string | undefined,
  file: string,
  line: number,
): boolean {
  const normalized = normalize(file);
  if (normalized === undefined) return false;
  return (index.get(normalized) ?? []).some(
    ({ startLine, endLine }) => line >= startLine && line <= endLine,
  );
}

function excerptLine(line: string, lineNumber: number): SourceExcerpt {
  const normalized = sanitizeSourceLine(line);
  const codePoints = Array.from(normalized);
  if (codePoints.length <= LIMITS.results.excerptCodePoints) {
    return Object.freeze({
      line: lineNumber,
      text: normalized,
      redacted: false,
      truncated: false,
    });
  }
  return Object.freeze({
    line: lineNumber,
    text: `${codePoints
      .slice(0, LIMITS.results.excerptCodePoints - 1)
      .join("")}…`,
    redacted: false,
    truncated: true,
  });
}

function copyFinding(
  finding: Finding,
  sourceExcerpt: SourceExcerpt | undefined,
): Finding {
  return Object.freeze({
    id: finding.id,
    check: finding.check,
    rule: finding.rule,
    severity: finding.severity,
    message: finding.message,
    ...(finding.messageRedaction === undefined
      ? {}
      : {
          messageRedaction: {
            redacted: true as const,
            reasons: [...finding.messageRedaction.reasons],
          },
        }),
    ...(finding.location === undefined
      ? {}
      : { location: Object.freeze({ ...finding.location }) }),
    ...(finding.remediation === undefined
      ? {}
      : { remediation: finding.remediation }),
    ...(finding.automaticFix === undefined
      ? {}
      : { automaticFix: finding.automaticFix }),
    ...(sourceExcerpt === undefined
      ? {}
      : { sourceExcerpt: Object.freeze({ ...sourceExcerpt }) }),
    attribution: Object.freeze({
      ...finding.attribution,
      evidence: Object.freeze([...finding.attribution.evidence]),
    }),
  });
}

function copyCheck(
  check: CheckResult,
  findings: readonly Finding[],
): CheckResult {
  return Object.freeze({
    ...(check.coverageEvidence === undefined
      ? {}
      : { coverageEvidence: sanitizeCoverageEvidence(check.coverageEvidence) }),
    ...(check.comparisonContext === undefined
      ? {}
      : {
          comparisonContext: sanitizeComparisonContext(check.comparisonContext),
        }),
    ...(check.eslintAnalysis === undefined
      ? {}
      : { eslintAnalysis: sanitizeEslintAnalysis(check.eslintAnalysis) }),
    ...(check.scopeReason === undefined
      ? {}
      : { scopeReason: check.scopeReason }),
    checkId: check.checkId,
    ...(check.target === undefined ? {} : { target: check.target }),
    status: check.status,
    durationMs: check.durationMs,
    findings: Object.freeze([...findings]),
    ...(check.error === undefined
      ? {}
      : { error: Object.freeze({ ...check.error }) }),
    ...(check.skipReason === undefined ? {} : { skipReason: check.skipReason }),
    ...(check.incompleteDisposition === undefined
      ? {}
      : { incompleteDisposition: check.incompleteDisposition }),
    ...(check.formattingCoverage === undefined
      ? {}
      : {
          formattingCoverage: sanitizeFormattingCoverage(
            check.formattingCoverage,
          ),
        }),
    ...(check.formattingProvenance === undefined ||
    check.formattingProvenance.length === 0
      ? {}
      : {
          formattingProvenance: Object.freeze(
            [...check.formattingProvenance].map((entry) =>
              Object.freeze({ ...entry }),
            ),
          ),
        }),
  });
}

export function omitSourceExcerpts(
  checks: readonly CheckResult[],
): readonly CheckResult[] {
  return Object.freeze(
    checks.map((check) =>
      copyCheck(
        check,
        check.findings.map((finding) => copyFinding(finding, undefined)),
      ),
    ),
  );
}

export async function enrichSourceExcerpts(
  checks: readonly CheckResult[],
  snapshot: Pick<RepositoryInspection, "snapshotRoot">,
  privateTargetResults: readonly CheckResult[] = checks,
): Promise<readonly CheckResult[]> {
  // Attribution and visibility decide what is reported, never what is secret.
  const secretRanges = secretRangeIndex([...checks, ...privateTargetResults]);
  const normalize = cachedPathNormalizer();
  const requestedLines = new Map<string, Set<number>>();
  for (const check of checks) {
    for (const finding of check.findings) {
      const line = finding.location?.startLine;
      const file = finding.location?.file;
      if (
        finding.check === "secrets" ||
        file === undefined ||
        line === undefined ||
        !Number.isSafeInteger(line) ||
        line < 1 ||
        overlapsSecretLine(secretRanges, normalize, file, line)
      ) {
        continue;
      }
      const lines = requestedLines.get(file) ?? new Set<number>();
      lines.add(line);
      requestedLines.set(file, lines);
    }
  }
  const sourceLines = new Map<
    string,
    Promise<ReadonlyMap<number, string> | undefined>
  >();
  const limit = pLimit(8);
  for (const [file, lines] of requestedLines) {
    sourceLines.set(
      file,
      limit(async () => {
        const path = normalize(file);
        if (path === undefined) return undefined;
        const registry = await captureSnapshotRegistry(snapshot.snapshotRoot, [
          path,
        ]);
        if (
          registry
            .entries()
            .some((entry) => hasIgnoredDirectorySegment(entry.repositoryPath))
        )
          return undefined;
        return readContainedLines(registry, path, [...lines], {
          maxCodePoints: LIMITS.results.excerptCodePoints + 1,
        });
      }).catch(() => undefined),
    );
  }

  const enrichedChecks = await Promise.all(
    checks.map(async (check) => {
      const findings = await Promise.all(
        check.findings.map(async (finding) => {
          const line = finding.location?.startLine;
          if (!Number.isSafeInteger(line) || line === undefined || line < 1) {
            return copyFinding(finding, undefined);
          }
          const file = finding.location?.file;
          if (
            finding.check === "secrets" ||
            (file !== undefined &&
              overlapsSecretLine(secretRanges, normalize, file, line))
          ) {
            return copyFinding(
              finding,
              Object.freeze({
                line,
                redacted: true,
                truncated: false,
              }),
            );
          }
          if (file === undefined) return copyFinding(finding, undefined);
          const lines = await sourceLines.get(file);
          const sourceLine = lines?.get(line);
          return copyFinding(
            finding,
            sourceLine === undefined
              ? undefined
              : excerptLine(sourceLine, line),
          );
        }),
      );
      return copyCheck(check, findings);
    }),
  );

  return Object.freeze(enrichedChecks);
}
