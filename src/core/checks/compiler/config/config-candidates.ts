import { posix } from "node:path";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import { workspaceContainsFile } from "#src/core/project/workspace-owner.js";

/**
 * The config that decides a workspace's settings: one from a folder above, or
 * else the one it is expected to declare, whether or not it exists.
 */
export function canonicalWorkspaceConfig({
  relativeRoot,
  tsconfigPaths,
}: Pick<WorkspaceInspection, "relativeRoot" | "tsconfigPaths">): string {
  return (
    tsconfigPaths.find((path) => !workspaceContainsFile(relativeRoot, path)) ??
    posix.join(relativeRoot, "tsconfig.json")
  );
}

export function referencedConfigPath(base: string): string {
  return base.endsWith(".json") ? base : posix.join(base, "tsconfig.json");
}

/** Relative extends checks a file and then its .json spelling. A project reference names a config or a directory. */
export function configCandidates(
  base: string,
  kind: "extends" | "reference",
): readonly string[] {
  if (kind === "reference") return [referencedConfigPath(base)];
  return base.endsWith(".json") ? [base] : [base, base + ".json"];
}
