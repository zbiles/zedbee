import { hasIgnoredDirectorySegment } from "../../../core/files/ignored-directories.js";
import { isRecord } from "../../../shared/is-record.js";
import { defined } from "../../../shared/defined.js";
import { canonicalText as text } from "../../../shared/canonical-text.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { Observation } from "../../../core/findings/types.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { ISSUE_TYPES } from "../contract/knip-config.js";
import type { NamedMessageListener } from "../../../core/checks/results/diagnostic-capture.js";
import type { CurrentPath } from "../../../core/findings/attribution/current-path.js";
import {
  analyzerIdentity,
  sourceEntityName,
} from "../../../core/findings/attribution/source-identity.js";

type IssueType = (typeof ISSUE_TYPES)[number];

/** What each problem is about, and what is wrong with it. */
const MESSAGES: Readonly<Record<IssueType, readonly [string, string]>> = {
  files: ["File", "is unused."],
  dependencies: ["Production dependency", "is unused."],
  devDependencies: ["Development dependency", "is unused."],
  unlisted: ["Imported dependency", "is not declared."],
  unresolved: ["Import", "cannot be resolved."],
  exports: ["Export", "is unused."],
  types: ["Exported type", "is unused."],
  nsExports: ["Namespace export", "is unused."],
  nsTypes: ["Namespace type", "is unused."],
  duplicates: ["Export", "is duplicated."],
};

/** How one side of the comparison is read. */
interface ReportReading {
  readonly currentPath?: CurrentPath | undefined;
  readonly onNamed?: NamedMessageListener | undefined;
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new TypeError(`Expected ${field}`);
  }
  return value;
}

function coordinate(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new TypeError("Expected Knip coordinate");
  }
  return value as number;
}

function message(type: IssueType): string {
  return MESSAGES[type].join(" ");
}

function namedMessage(type: IssueType, names: readonly string[]): string {
  const [subject, problem] = MESSAGES[type];
  return `${subject} '${names.join(", ")}' ${problem}`;
}

function issueName(names: readonly string[]): string {
  return sourceEntityName(JSON.stringify([...names].sort(compareCodeUnits)));
}

function itemObservations(
  type: IssueType,
  file: string,
  rawItems: unknown,
  { currentPath, onNamed }: ReportReading,
): readonly Observation[] {
  if (!Array.isArray(rawItems)) throw new TypeError("Expected Knip issue list");
  const groups =
    type === "duplicates" ? rawItems : rawItems.map((item) => [item]);
  return groups.flatMap((rawGroup): Observation[] => {
    if (!Array.isArray(rawGroup) || rawGroup.length === 0) {
      throw new TypeError("Expected Knip issue group");
    }
    const items = rawGroup.map((item) => record(item, "Knip issue"));
    const names = items.map((item) => text(item.name, "Knip issue name"));
    const line = coordinate(items[0]?.line);
    const column = coordinate(items[0]?.col);
    // Terminal use does not require a static import or script reference.
    if (
      (type === "dependencies" || type === "devDependencies") &&
      names.length === 1 &&
      names[0] === "zedbee"
    )
      return [];
    const name = issueName(names);
    const observation: Observation = {
      check: "deadCode",
      rule: type,
      identity: analyzerIdentity(type, file, name),
      ...(currentPath === undefined
        ? {}
        : {
            comparisonIdentity: analyzerIdentity(
              type,
              currentPath(file),
              // An unused file is named by its own path.
              type === "files" ? issueName(names.map(currentPath)) : name,
            ),
          }),
      severity: "error",
      message: message(type),
      entity: {
        kind: `knip-${type}`,
        name,
        file,
      },
      location: {
        file,
        ...defined({ startLine: line, startColumn: column }),
      },
    };
    // An unused file is already named by its location.
    if (type !== "files") onNamed?.(observation, namedMessage(type, names));
    return [observation];
  });
}

/**
 * True when a package name could be an import through a tsconfig shortcut.
 * Knip shortens `@lib/deep/file` to `@lib/deep`, so either may be longer.
 */
function isShortcut(name: unknown, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => {
    const [prefix = "", wildcard] = pattern.split("*");
    if (typeof name !== "string" || prefix === "") return false;
    return (
      prefix === name ||
      prefix.startsWith(`${name}/`) ||
      (wildcard !== undefined && name.startsWith(prefix))
    );
  });
}

interface Shortcuts {
  readonly shortcutPatterns?: readonly string[];
  /** The ones that lead to an installed package, which Knip cannot see. */
  readonly installedPatterns?: readonly string[];
}

function issueList(value: unknown = []): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError("Expected Knip issue list");
  return value;
}

/** Knip calls a broken shortcut an undeclared package, which it is not. */
function withBrokenShortcuts(
  row: Record<string, unknown>,
  { shortcutPatterns = [], installedPatterns = [] }: Shortcuts,
): Record<string, unknown> {
  const unlisted = issueList(row.unlisted);
  const unresolved = issueList(row.unresolved);
  const isNamedBy = (patterns: readonly string[]) => (item: unknown) =>
    isShortcut(record(item, "Knip issue").name, patterns);
  const isBroken = isNamedBy(shortcutPatterns);
  const isInstalled = isNamedBy(installedPatterns);
  return {
    ...row,
    unlisted: unlisted.filter((item) => !isBroken(item)),
    unresolved: [...unresolved, ...unlisted.filter(isBroken)].filter(
      (item) => !isInstalled(item),
    ),
  };
}

export function parseKnipReport(
  value: unknown,
  allowedFiles: ReadonlySet<string>,
  {
    shortcutPatterns,
    installedPatterns,
    ...reading
  }: ReportReading & Shortcuts = {},
): readonly Observation[] {
  const report = record(value, "Knip report");
  if (!Array.isArray(report.issues))
    throw new TypeError("Expected Knip issues");
  const observations: Observation[] = [];
  for (const rawRow of report.issues) {
    const row = withBrokenShortcuts(
      record(rawRow, "Knip issue row"),
      defined({ shortcutPatterns, installedPatterns }),
    );
    const file = normalizeRepositoryRelativePath(text(row.file, "Knip file"));
    // Knip reads code in folders like dist to see what it uses.
    if (hasIgnoredDirectorySegment(file)) continue;
    if (!allowedFiles.has(file)) {
      throw new TypeError("Knip issue escaped inspected files");
    }
    for (const type of ISSUE_TYPES) {
      if (row[type] !== undefined) {
        observations.push(...itemObservations(type, file, row[type], reading));
      }
    }
  }
  const unique = new Map<string, Observation>();
  for (const observation of observations) {
    unique.set(`${observation.rule}:${observation.identity}`, observation);
  }
  return Object.freeze(
    [...unique.values()].sort((left, right) =>
      compareCodeUnits(left.identity, right.identity),
    ),
  );
}
