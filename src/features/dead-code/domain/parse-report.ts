import { hasIgnoredDirectorySegment } from "../../../core/files/ignored-directories.js";
import { isRecord } from "../../../shared/is-record.js";
import { defined } from "../../../shared/defined.js";
import { canonicalText as text } from "../../../shared/canonical-text.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { Observation } from "../../../core/findings/types.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { ISSUE_TYPES } from "../contract/knip-config.js";
import type { CurrentPath } from "../../../core/findings/attribution/current-path.js";
import {
  analyzerIdentity,
  sourceEntityName,
} from "../../../core/findings/attribution/source-identity.js";

type IssueType = (typeof ISSUE_TYPES)[number];

const MESSAGES: Readonly<Record<IssueType, string>> = {
  files: "File is unused.",
  dependencies: "Production dependency is unused.",
  devDependencies: "Development dependency is unused.",
  unlisted: "Imported dependency is not declared.",
  unresolved: "Import cannot be resolved.",
  exports: "Export is unused.",
  types: "Exported type is unused.",
  nsExports: "Namespace export is unused.",
  nsTypes: "Namespace type is unused.",
  duplicates: "Export is duplicated.",
};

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
  return MESSAGES[type];
}

function issueName(names: readonly string[]): string {
  return sourceEntityName(JSON.stringify([...names].sort(compareCodeUnits)));
}

function itemObservations(
  type: IssueType,
  file: string,
  rawItems: unknown,
  currentPath: CurrentPath | undefined,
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
    return [
      {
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
      },
    ];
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

/** Knip calls a broken shortcut an undeclared package, which it is not. */
function withBrokenShortcuts(
  row: Record<string, unknown>,
  patterns: readonly string[],
): Record<string, unknown> {
  if (!Array.isArray(row.unlisted)) return row;
  const broken = row.unlisted.filter((item) =>
    isShortcut(record(item, "Knip issue").name, patterns),
  );
  if (broken.length === 0) return row;
  if (row.unresolved !== undefined && !Array.isArray(row.unresolved))
    throw new TypeError("Expected Knip issue list");
  return {
    ...row,
    unlisted: row.unlisted.filter((item) => !broken.includes(item)),
    unresolved: [...(row.unresolved ?? []), ...broken],
  };
}

export function parseKnipReport(
  value: unknown,
  allowedFiles: ReadonlySet<string>,
  {
    shortcutPatterns = [],
    currentPath,
  }: {
    readonly shortcutPatterns?: readonly string[];
    readonly currentPath?: CurrentPath | undefined;
  } = {},
): readonly Observation[] {
  const report = record(value, "Knip report");
  if (!Array.isArray(report.issues))
    throw new TypeError("Expected Knip issues");
  const observations: Observation[] = [];
  for (const rawRow of report.issues) {
    const row = withBrokenShortcuts(
      record(rawRow, "Knip issue row"),
      shortcutPatterns,
    );
    const file = normalizeRepositoryRelativePath(text(row.file, "Knip file"));
    // Knip reads code in folders like dist to see what it uses.
    if (hasIgnoredDirectorySegment(file)) continue;
    if (!allowedFiles.has(file)) {
      throw new TypeError("Knip issue escaped inspected files");
    }
    for (const type of ISSUE_TYPES) {
      if (row[type] !== undefined) {
        observations.push(
          ...itemObservations(type, file, row[type], currentPath),
        );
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
