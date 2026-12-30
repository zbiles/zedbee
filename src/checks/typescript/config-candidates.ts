import { posix } from "node:path";
import type { WorkspaceInspection } from "../../core/project/types.js";

/** The config a workspace is expected to declare, whether or not it exists. */
export function canonicalWorkspaceConfig(
  workspace: Pick<WorkspaceInspection, "relativeRoot">,
): string {
  return workspace.relativeRoot === "."
    ? "tsconfig.json"
    : `${workspace.relativeRoot}/tsconfig.json`;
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
