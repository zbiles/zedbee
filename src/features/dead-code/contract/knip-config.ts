/** The kinds of problem Swarm asks Knip to report. */
export const ISSUE_TYPES = [
  "files",
  "dependencies",
  "devDependencies",
  "unlisted",
  "unresolved",
  "exports",
  "types",
  "nsExports",
  "nsTypes",
  "duplicates",
] as const;

export type WorkspacePaths = Readonly<Record<string, readonly string[]>>;

export interface ManagedKnipWorkspace {
  readonly entry: readonly string[];
  readonly ignoreDependencies: readonly string[];
  readonly project: readonly string[];
  readonly ignore: readonly string[];
  readonly paths?: WorkspacePaths;
}

export interface ManagedKnipConfig {
  readonly [key: string]: unknown;
  readonly include: readonly string[];
  readonly ignore: readonly string[];
  readonly workspaces: Readonly<Record<string, ManagedKnipWorkspace>>;
}
