import { posix } from "node:path";
import { isRecord } from "../../../../shared/is-record.js";
import { leavesFolder } from "../../../../shared/repository-path.js";

/** Everything a workspace's source could be importing. */
export interface SourceMentions {
  /** Quoted words that could name a package or use an alias. */
  readonly specifiers: Set<string>;
  /** Repository paths, without knowing whether they exist. */
  readonly paths: Set<string>;
  /** Folders that a pattern could take any file from. */
  readonly folders: Set<string>;
}

export function noMentions(): SourceMentions {
  return { specifiers: new Set(), paths: new Set(), folders: new Set() };
}

export function strings(value: unknown): readonly string[] {
  if (Array.isArray(value)) return value.flatMap(strings);
  return typeof value === "string" ? [value] : [];
}

/** The folder or file before a pattern's first wildcard. */
export function fixedPart(pattern: string): string {
  const segments = pattern.split("/");
  const wildcard = segments.findIndex((segment) => /[*?]/u.test(segment));
  return wildcard === -1
    ? pattern
    : segments.slice(0, wildcard).join("/") || ".";
}

/** Undefined when the path leaves the repository. */
export function pathFrom(folder: string, request: string): string | undefined {
  const path = posix.normalize(posix.join(folder, request));
  return leavesFolder(path) ? undefined : path.replace(/\/$/u, "");
}

/** What TypeScript imports to check JSX, given where it comes from. */
export function jsxRuntimes(source: string): readonly string[] {
  return [source, `${source}/jsx-runtime`, `${source}/jsx-dev-runtime`];
}

/**
 * Collects every quoted word instead of parsing imports. An import that the
 * compiler follows is always quoted, also in a JSDoc comment or a
 * `/// <reference>`, so this can find too much but not too little.
 */
export function addSourceMentions(
  mentions: SourceMentions,
  path: string,
  text: string,
): void {
  const folder = posix.dirname(path);
  for (const [, word] of text.matchAll(/["'`]([^"'`\r\n]+)/gu)) {
    const target = pathFrom(folder, word!);
    if (target !== undefined) mentions.paths.add(target);
    if (!word!.startsWith(".")) mentions.specifiers.add(word!);
  }
  for (const [, source] of text.matchAll(/@jsxImportSource\s+(\S+)/gu))
    for (const specifier of jsxRuntimes(source!))
      mentions.specifiers.add(specifier);
}

/** The `package.json` fields that decide which file an import gets. */
const ENTRY_FIELDS = [
  "main",
  "module",
  "types",
  "typings",
  "typesVersions",
  "exports",
  "imports",
];

function stringsWithin(value: unknown): readonly string[] {
  return isRecord(value)
    ? Object.values(value).flatMap(stringsWithin)
    : Array.isArray(value)
      ? value.flatMap(stringsWithin)
      : strings(value);
}

/** Collects where a `package.json` sends the imports it answers. */
export function addManifestMentions(
  mentions: SourceMentions,
  path: string,
  text: string,
): void {
  const manifest: unknown = JSON.parse(text);
  if (!isRecord(manifest)) return;
  for (const target of stringsWithin(
    ENTRY_FIELDS.map((field) => manifest[field]),
  )) {
    const folder = pathFrom(posix.dirname(path), fixedPart(target));
    if (folder !== undefined) mentions.folders.add(folder);
    // `imports` can also send a `#name` to another package.
    if (!target.startsWith(".")) mentions.specifiers.add(target);
  }
}
