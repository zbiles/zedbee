import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, posix, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { compareCodeUnits } from "../../shared/compare.js";
import type { Observation } from "../../findings/types.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { isRecord } from "../../shared/is-record.js";
import type {
  JscpdClone,
  JscpdFileFragment,
  JscpdReport,
  NormalizedClone,
  NormalizedCloneFragment,
  NormalizedDuplicationReport,
} from "./types.js";

const SHA256_HEX = /^[a-f0-9]{64}$/u;

function object(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError(`Expected ${field} to be an object`);
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new TypeError(`Expected ${field} to be a positive integer`);
  }
  return value as number;
}

export function isPercentage(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 100
  );
}

function finitePercentage(value: unknown): number {
  if (!isPercentage(value)) {
    throw new TypeError("Expected jscpd duplicate percentage");
  }
  return value;
}

function normalizedTokenHash(fragment: string): string {
  if (typeof fragment !== "string" || fragment.length === 0) {
    throw new TypeError("Expected a non-empty jscpd clone fragment");
  }
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    ts.LanguageVariant.JSX,
    fragment,
  );
  const tokens: string[] = [];
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken;) {
    tokens.push(String(token));
    token = scanner.scan();
  }
  if (tokens.length === 0) throw new TypeError("Expected clone tokens");
  return createHash("sha256").update(tokens.join(","), "utf8").digest("hex");
}

function portableRelative(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}

/** The source file that is the same inode as `name`, if any. */
function sameInodeSource(
  name: string,
  snapshotRoot: string,
  sourceFiles: readonly string[],
): string | undefined {
  try {
    const reportedMetadata = statSync(name);
    const reportedBasename = basename(name).toLowerCase();
    for (const sourceFile of sourceFiles) {
      if (posix.basename(sourceFile).toLowerCase() !== reportedBasename) {
        continue;
      }
      const sourceMetadata = statSync(resolve(snapshotRoot, sourceFile));
      if (
        reportedMetadata.ino !== 0 &&
        reportedMetadata.dev === sourceMetadata.dev &&
        reportedMetadata.ino === sourceMetadata.ino
      ) {
        return sourceFile;
      }
    }
  } catch {
    // Invalid or missing paths still fail with the original boundary error.
  }
  return undefined;
}

function absoluteReportedPath(
  name: string,
  snapshotRoot: string,
  sourceFiles: readonly string[],
): string {
  try {
    return normalizeRepositoryRelativePath(
      portableRelative(snapshotRoot, name),
    );
  } catch (directError) {
    try {
      return normalizeRepositoryRelativePath(
        portableRelative(realpathSync(snapshotRoot), realpathSync(name)),
      );
    } catch {
      const sourceFile = sameInodeSource(name, snapshotRoot, sourceFiles);
      if (sourceFile !== undefined) return sourceFile;
      throw directError;
    }
  }
}

function workspaceReportedPath(
  name: string,
  workspaceRoot: string,
  sourceFiles: readonly string[],
): string {
  const workspaceRelative = normalizeRepositoryRelativePath(
    name.replaceAll("\\", "/"),
  );
  const direct = normalizeRepositoryRelativePath(
    workspaceRoot === "."
      ? workspaceRelative
      : posix.join(workspaceRoot, workspaceRelative),
  );
  if (sourceFiles.includes(direct)) return direct;
  const matches = sourceFiles.filter(
    (file) =>
      file === workspaceRelative || file.endsWith(`/${workspaceRelative}`),
  );
  return matches.length === 1 ? matches[0]! : direct;
}

function reportedPath(
  name: unknown,
  snapshotRoot: string,
  workspaceRoot: string,
  sourceFiles: readonly string[],
): string {
  if (typeof name !== "string" || name.length === 0) {
    throw new TypeError("Expected a jscpd fragment path");
  }
  return isAbsolute(name)
    ? absoluteReportedPath(name, snapshotRoot, sourceFiles)
    : workspaceReportedPath(name, workspaceRoot, sourceFiles);
}

export function normalizeCloneFragment(
  input: JscpdFileFragment,
  snapshotRoot: string,
  workspaceRoot: string,
  sourceFiles: readonly string[],
): NormalizedCloneFragment {
  const value = object(input, "jscpd fragment");
  const startLoc = object(value.startLoc, "jscpd start location");
  const endLoc = object(value.endLoc, "jscpd end location");
  const startLine = positiveInteger(startLoc.line, "jscpd start line");
  const endLine = positiveInteger(endLoc.line, "jscpd end line");
  if (endLine < startLine) throw new TypeError("Expected ordered clone lines");
  return Object.freeze({
    file: reportedPath(value.name, snapshotRoot, workspaceRoot, sourceFiles),
    startLine,
    endLine,
    ...(Number.isSafeInteger(startLoc.position) &&
    (startLoc.position as number) >= 0 &&
    Number.isSafeInteger(endLoc.position) &&
    (endLoc.position as number) >= (startLoc.position as number)
      ? {
          startOffset: startLoc.position as number,
          endOffset: endLoc.position as number,
        }
      : {}),
  });
}

function fragmentKey(value: NormalizedCloneFragment): string {
  return JSON.stringify([
    value.file,
    value.startLine,
    value.startColumn ?? null,
    value.endLine,
    value.endColumn ?? null,
  ]);
}

export function cloneIdentity(
  left: NormalizedCloneFragment,
  right: NormalizedCloneFragment,
  tokenHash: string,
): string {
  if (!SHA256_HEX.test(tokenHash)) {
    throw new TypeError("Expected a canonical clone token hash");
  }
  const fragments = [fragmentKey(left), fragmentKey(right)].sort(
    compareCodeUnits,
  );
  return `clone:${createHash("sha256")
    .update(JSON.stringify([fragments, tokenHash]), "utf8")
    .digest("hex")}`;
}

export function normalizeClone(
  raw: JscpdClone,
  snapshotRoot: string,
  workspaceRoot: string,
  sourceFiles: readonly string[] = [],
  fallbackTokenHash?: string,
): NormalizedClone {
  const value = object(raw, "jscpd clone");
  const tokens = positiveInteger(value.tokens, "jscpd clone tokens");
  const tokenHash =
    value.fragment === "" && SHA256_HEX.test(fallbackTokenHash ?? "")
      ? fallbackTokenHash!
      : normalizedTokenHash(value.fragment as string);
  const fragments = [
    normalizeCloneFragment(
      value.firstFile as unknown as JscpdFileFragment,
      snapshotRoot,
      workspaceRoot,
      sourceFiles,
    ),
    normalizeCloneFragment(
      value.secondFile as unknown as JscpdFileFragment,
      snapshotRoot,
      workspaceRoot,
      sourceFiles,
    ),
  ].sort((left, right) =>
    compareCodeUnits(fragmentKey(left), fragmentKey(right)),
  ) as [NormalizedCloneFragment, NormalizedCloneFragment];
  return Object.freeze({
    identity: cloneIdentity(fragments[0], fragments[1], tokenHash),
    tokenHash,
    tokens,
    fragments: Object.freeze(fragments),
  });
}

function jscpdReport(raw: unknown): JscpdReport {
  const report = object(raw, "jscpd report") as unknown as JscpdReport;
  if (!Array.isArray(report.duplicates)) {
    throw new TypeError("Expected jscpd duplicates");
  }
  return report;
}

export function parseJscpdReport(
  raw: unknown,
  snapshotRoot: string,
  workspaceRoot: string,
  sourceFiles: readonly string[] = [],
  fallbackTokenHashes: ReadonlyMap<number, string> = new Map(),
): NormalizedDuplicationReport {
  const report = jscpdReport(raw);
  const statistics = object(report.statistics, "jscpd statistics");
  const total = object(statistics.total, "jscpd total statistics");
  const clones = report.duplicates
    .map((clone, index) =>
      normalizeClone(
        clone,
        snapshotRoot,
        workspaceRoot,
        sourceFiles,
        fallbackTokenHashes.get(index),
      ),
    )
    .sort((left, right) => compareCodeUnits(left.identity, right.identity));
  if (new Set(clones.map(({ identity }) => identity)).size !== clones.length) {
    throw new TypeError("Expected unique normalized jscpd clones");
  }
  return Object.freeze({
    percentage: finitePercentage(total.percentage),
    clones: Object.freeze(clones),
  });
}

export function missingCloneFragmentLocations(
  raw: unknown,
  snapshotRoot: string,
  workspaceRoot: string,
  sourceFiles: readonly string[],
): readonly Readonly<{
  index: number;
  location: NormalizedCloneFragment;
}>[] {
  const report = jscpdReport(raw);
  return Object.freeze(
    report.duplicates.flatMap((clone, index) => {
      const value = object(clone, "jscpd clone");
      if (value.fragment !== "") return [];
      return [
        Object.freeze({
          index,
          location: normalizeCloneFragment(
            value.firstFile as unknown as JscpdFileFragment,
            snapshotRoot,
            workspaceRoot,
            sourceFiles,
          ),
        }),
      ];
    }),
  );
}

export function cloneObservations(
  report: NormalizedDuplicationReport,
  threshold: number,
): readonly Observation[] {
  if (!isPercentage(threshold)) {
    throw new TypeError("Expected a duplication percentage threshold");
  }
  if (report.percentage <= threshold) return Object.freeze([]);
  return Object.freeze(
    report.clones.flatMap((clone) =>
      clone.fragments.map((location, index): Observation => ({
        check: "duplication",
        rule: "duplicate-fragment",
        identity: `${clone.identity}/fragment=${index + 1}`,
        severity: "error",
        message: "Duplicated code exceeds the configured project threshold.",
        location,
        remediation: "Extract shared logic or remove the duplicated fragment.",
      })),
    ),
  );
}
