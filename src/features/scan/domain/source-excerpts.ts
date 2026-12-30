import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import pLimit from "p-limit";
import type {
  CheckResult,
  Finding,
  SourceExcerpt,
} from "../../../core/findings/types.js";
import { captureSnapshotRegistry } from "../../../core/project/capture-snapshot-registry.js";
import { readContainedLines } from "../../../core/project/contained-lines.js";
import { hasIgnoredDirectorySegment } from "../../../core/project/ignored-directories.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { sanitizeSourceLine } from "../../../shared/source-line.js";
import { copyCheck, copyFinding } from "./copy-check-result.js";
import { SecretLines } from "./secret-ranges.js";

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

type SourceLines = ReadonlyMap<
  string,
  Promise<ReadonlyMap<number, string> | undefined>
>;

function isLineNumber(line: number | undefined): line is number {
  return line !== undefined && Number.isSafeInteger(line) && line >= 1;
}

/** The lines each file must supply; lines that hold a secret are never read. */
function requestedLines(
  checks: readonly CheckResult[],
  secrets: SecretLines,
): ReadonlyMap<string, ReadonlySet<number>> {
  const requested = new Map<string, Set<number>>();
  for (const check of checks) {
    for (const finding of check.findings) {
      const line = finding.location?.startLine;
      const file = finding.location?.file;
      if (
        checkDefinition(finding.check)?.redactsSource ||
        file === undefined ||
        !isLineNumber(line) ||
        secrets.covers(file, line)
      ) {
        continue;
      }
      const lines = requested.get(file) ?? new Set<number>();
      lines.add(line);
      requested.set(file, lines);
    }
  }
  return requested;
}

async function readLines(
  snapshotRoot: string,
  path: string,
  lines: ReadonlySet<number>,
): Promise<ReadonlyMap<number, string> | undefined> {
  const registry = await captureSnapshotRegistry(snapshotRoot, [path]);
  if (
    registry
      .entries()
      .some((entry) => hasIgnoredDirectorySegment(entry.repositoryPath))
  )
    return undefined;
  return readContainedLines(registry, path, [...lines], {
    maxCodePoints: LIMITS.results.excerptCodePoints + 1,
  });
}

function readSourceLines(
  snapshotRoot: string,
  requested: ReadonlyMap<string, ReadonlySet<number>>,
  secrets: SecretLines,
): SourceLines {
  const limit = pLimit(8);
  return new Map(
    [...requested].map(([file, lines]) => [
      file,
      limit(async () => {
        const path = secrets.normalize(file);
        return path === undefined
          ? undefined
          : readLines(snapshotRoot, path, lines);
      }).catch(() => undefined),
    ]),
  );
}

async function sourceExcerpt(
  finding: Finding,
  secrets: SecretLines,
  sourceLines: SourceLines,
): Promise<SourceExcerpt | undefined> {
  const line = finding.location?.startLine;
  if (!isLineNumber(line)) return undefined;
  const file = finding.location?.file;
  if (
    checkDefinition(finding.check)?.redactsSource ||
    (file !== undefined && secrets.covers(file, line))
  )
    return Object.freeze({ line, redacted: true, truncated: false });
  if (file === undefined) return undefined;
  const text = (await sourceLines.get(file))?.get(line);
  return text === undefined ? undefined : excerptLine(text, line);
}

export async function enrichSourceExcerpts(
  checks: readonly CheckResult[],
  snapshot: Pick<RepositoryInspection, "snapshotRoot">,
  privateTargetResults: readonly CheckResult[] = checks,
): Promise<readonly CheckResult[]> {
  // Attribution and visibility decide what is reported, never what is secret.
  const secrets = new SecretLines([...checks, ...privateTargetResults]);
  const sourceLines = readSourceLines(
    snapshot.snapshotRoot,
    requestedLines(checks, secrets),
    secrets,
  );
  return Object.freeze(
    await Promise.all(
      checks.map(async (check) =>
        copyCheck(
          check,
          await Promise.all(
            check.findings.map(async (finding) =>
              copyFinding(
                finding,
                await sourceExcerpt(finding, secrets, sourceLines),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}
