import { LOCKFILE_MANAGERS } from "#src/core/project/package-manager.js";
import { basename, extname } from "node:path";

// Package managers own these generated files; other checks still inspect them.
const GENERATED_LOCKFILES: ReadonlySet<string> = new Set(
  Object.keys(LOCKFILE_MANAGERS),
);

const PARSERS = {
  ".css": "css",
  ".js": "babel",
  ".json": "json",
  ".jsonc": "json",
  ".jsx": "babel",
  ".md": "markdown",
  ".markdown": "markdown",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".yaml": "yaml",
  ".yml": "yaml",
} as const;

/** Prettier writes these the way npm does, with every list on its own lines. */
const PACKAGE_MANIFESTS: ReadonlySet<string> = new Set([
  "package.json",
  "composer.json",
]);

type SupportedExtension = keyof typeof PARSERS;

type PrettierParser = (typeof PARSERS)[SupportedExtension] | "json-stringify";

export function prettierParserFor(file: string): PrettierParser | undefined {
  if (isGeneratedLockfile(file)) {
    return undefined;
  }
  if (PACKAGE_MANIFESTS.has(basename(file.replaceAll("\\", "/"))))
    return "json-stringify";
  return PARSERS[extname(file).toLowerCase() as SupportedExtension];
}

export function isSupportedPrettierPath(file: string): boolean {
  return prettierParserFor(file) !== undefined;
}

export function isGeneratedLockfile(file: string): boolean {
  return GENERATED_LOCKFILES.has(basename(file.replaceAll("\\", "/")));
}

/** Project Prettier and its plugins decide parser support inside the worker. */
export function isFormattingCandidate(
  file: string,
  engine: "managed" | "project",
): boolean {
  return engine === "project"
    ? !isGeneratedLockfile(file)
    : isSupportedPrettierPath(file);
}
