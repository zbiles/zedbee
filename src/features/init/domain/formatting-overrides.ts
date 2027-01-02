import { reconcileGeneratedOverrides } from "./prettier/generated-formatting-overrides.js";
import type {
  CreateInitProposalOptions,
  InitFormattingImport,
} from "../contract/types.js";

export function importedOverrideEntries(
  imported: InitFormattingImport | undefined,
): readonly Record<string, unknown>[] {
  if (imported === undefined) return [];
  return imported.overrides.map((override) => ({
    files: [...override.files],
    ...(override.excludeFiles.length === 0
      ? {}
      : { excludeFiles: [...override.excludeFiles] }),
    checks: { formatting: { settings: override.settings } },
    generated: "prettier-copy",
  }));
}

export function engineOverrideEntries(
  projectRoots: readonly string[],
): readonly Record<string, unknown>[] {
  return projectRoots.map((projectRoot) => ({
    files: [`${projectRoot}/**`],
    checks: { formatting: { engine: "project" } },
    generated: "prettier-engine",
  }));
}

/**
 * Ownership is decided exclusively by the authorship marker Zedbee wrote;
 * hand-authored entries that merely look similar are never touched.
 */
export function isGeneratedOverrideEntry(entry: unknown): boolean {
  return (
    typeof entry === "object" &&
    entry !== null &&
    ((entry as Record<string, unknown>).generated === "prettier-copy" ||
      (entry as Record<string, unknown>).generated === "prettier-engine")
  );
}

/** Turns formatting off outside the projects when only they are in scope. */
export function applyFormattingScope(
  source: string,
  options: CreateInitProposalOptions,
): string {
  if (options.formattingScope === undefined) return source;
  const roots = options.formattingScopeRoots ?? [];
  return reconcileGeneratedOverrides(
    source,
    (entry) =>
      typeof entry === "object" &&
      entry !== null &&
      (entry as Record<string, unknown>).generated === "prettier-scope",
    options.formattingScope === "projects" &&
      roots.length > 0 &&
      !roots.includes(".")
      ? [
          {
            files: ["**"],
            excludeFiles: roots.map((root) => `${root}/**`),
            checks: { formatting: "off" },
            generated: "prettier-scope",
          },
        ]
      : [],
  );
}
