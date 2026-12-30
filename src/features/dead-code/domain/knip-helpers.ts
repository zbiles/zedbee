import type { CommentImports } from "../../../core/checks/compiler/module-specifiers.js";
import { pinnedKnipModuleUrl } from "../../../core/checks/contract/managed-knip.js";

export interface KnipHelpers {
  readonly sanitizeSpecifier: (specifier: string) => string;
  readonly collectCommentImports: CommentImports;
}

/**
 * Reuse the pinned engine's spelling rules (loader prefixes, queries, fragments),
 * so validation sees the same source specifier as Knip. Never load project code.
 */
export async function loadKnipHelpers(): Promise<KnipHelpers> {
  const modules = (await import(pinnedKnipModuleUrl("util", "modules.js"))) as {
    sanitizeSpecifier?: unknown;
  };
  if (typeof modules.sanitizeSpecifier !== "function")
    throw new TypeError("Invalid pinned Knip module helpers");
  const comments = (await import(
    pinnedKnipModuleUrl("typescript", "comments.js")
  )) as { extractImportsFromComments?: unknown };
  if (typeof comments.extractImportsFromComments !== "function")
    throw new TypeError("Invalid pinned Knip comment helpers");
  return {
    sanitizeSpecifier:
      modules.sanitizeSpecifier as KnipHelpers["sanitizeSpecifier"],
    collectCommentImports:
      comments.extractImportsFromComments as CommentImports,
  };
}
