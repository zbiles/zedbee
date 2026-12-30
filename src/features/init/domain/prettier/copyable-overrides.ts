import type { ImportedFormattingOverride } from "../../../../core/checks/contract/project-prettier.js";
import type { FormattingSettings } from "../../../../core/configuration/checks/formatting.js";
import { isRecord } from "../../../../shared/is-record.js";
import { supportedSettings } from "./copyable-settings.js";

function patternList(value: unknown): readonly string[] | undefined {
  if (typeof value === "string") return Object.freeze([value]);
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    return Object.freeze([...value]);
  }
  return undefined;
}

function scopedPattern(
  prefix: string,
  pattern: string,
  basename: boolean,
): string {
  const relative = basename
    ? `**/${pattern}`
    : pattern.replace(/^(?:\.\/)+/u, "");
  // Glob syntax is not a filesystem path: internal /./ segments affect native
  // matching and must survive rebasing into a nested configuration scope.
  return prefix === "" || prefix === "." ? relative : `${prefix}/${relative}`;
}

function splitNegation(pattern: string): { pattern: string; negated: boolean } {
  let count = 0;
  while (pattern[count] === "!" && pattern[count + 1] !== "(") count++;
  return { pattern: pattern.slice(count), negated: count % 2 === 1 };
}

interface OverrideEntry {
  readonly files: readonly string[];
  readonly excludeFiles: readonly string[];
  readonly settings: Partial<FormattingSettings>;
}

/** Exclusions as managed globs, or `undefined` when one cannot be exact. */
function copyableExclusions(
  excludeFiles: readonly string[],
  prefix: string,
  basename: boolean,
  limitations: string[],
): readonly string[] | undefined {
  const exclusions: string[] = [];
  let representable = true;
  for (const exclusion of excludeFiles) {
    let pattern = splitNegation(exclusion).pattern;
    if (basename) {
      // A globstar can consume zero directories even when native matching
      // receives just the basename. Literal directory segments cannot.
      pattern = pattern
        .replace(/^(?:\.\/)+/u, "")
        .replace(/^(?:\*\*\/)+/u, "")
        .replace(/(?:\/\*\*)+$/u, "");
      if (pattern.includes("/")) {
        if (/[{}()[\]]/u.test(pattern)) {
          limitations.push(
            "A Prettier override has basename excludeFiles with slash-containing alternatives that cannot be copied exactly.",
          );
          representable = false;
        }
        continue;
      }
    }
    exclusions.push(scopedPattern(prefix, pattern, basename));
  }
  return representable ? exclusions : undefined;
}

/** A negated include covers everything except its pattern, so it stands alone. */
function groupOverrides(
  { files, excludeFiles: exclusions, settings }: OverrideEntry,
  prefix: string,
  basename: boolean,
): ImportedFormattingOverride[] {
  const overrides: ImportedFormattingOverride[] = [];
  const positive: string[] = [];
  for (const file of files) {
    const parsed = splitNegation(file);
    const pattern = scopedPattern(prefix, parsed.pattern, basename);
    if (parsed.negated) {
      overrides.push(
        Object.freeze({
          files: Object.freeze([scopedPattern(prefix, "**/*", false)]),
          excludeFiles: Object.freeze([...exclusions, pattern]),
          settings,
        }),
      );
    } else positive.push(pattern);
  }
  if (positive.length > 0)
    overrides.push(
      Object.freeze({
        files: Object.freeze(positive),
        excludeFiles: Object.freeze(exclusions),
        settings,
      }),
    );
  return overrides;
}

/** One override's supported parts, or `undefined` after reporting why not. */
function readOverrideEntry(
  entry: unknown,
  limitations: string[],
): OverrideEntry | undefined {
  if (!isRecord(entry)) {
    limitations.push("A Prettier override entry is not a plain object.");
    return undefined;
  }
  const files = patternList(entry.files);
  if (files === undefined || files.length === 0) {
    limitations.push("A Prettier override entry has no usable files pattern.");
    return undefined;
  }
  const excludeFiles =
    entry.excludeFiles === undefined ? [] : patternList(entry.excludeFiles);
  if (
    excludeFiles === undefined ||
    excludeFiles.some((pattern) => pattern.trim().length === 0)
  ) {
    limitations.push(
      "A Prettier override has invalid excludeFiles and was not copied.",
    );
    return undefined;
  }
  const settings = supportedSettings(
    entry.options,
    limitations,
    "Prettier override",
  );
  // Native Prettier partitions includes by basename/path matching, and
  // uses that same mode for every exclusion in the corresponding group.
  // Negated exclusions require intersections unavailable in managed globs.
  if (excludeFiles.some((pattern) => splitNegation(pattern).negated)) {
    limitations.push(
      "A Prettier override has negated excludeFiles that cannot be copied exactly.",
    );
    return undefined;
  }
  return { files, excludeFiles, settings };
}

export function parseOverrides(
  value: unknown,
  limitations: string[],
  prefix: string,
): readonly ImportedFormattingOverride[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    limitations.push(
      "Prettier overrides are not an array and were not copied.",
    );
    return [];
  }
  const overrides: ImportedFormattingOverride[] = [];
  for (const candidate of value) {
    const entry = readOverrideEntry(candidate, limitations);
    if (entry === undefined) continue;
    for (const basename of [true, false]) {
      const files = entry.files.filter(
        (pattern) => !pattern.includes("/") === basename,
      );
      if (files.length === 0) continue;
      const excludeFiles = copyableExclusions(
        entry.excludeFiles,
        prefix,
        basename,
        limitations,
      );
      if (excludeFiles !== undefined)
        overrides.push(
          ...groupOverrides(
            { files, excludeFiles, settings: entry.settings },
            prefix,
            basename,
          ),
        );
    }
  }
  return Object.freeze(overrides);
}
