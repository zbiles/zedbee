export type PackageManager = "npm" | "pnpm" | "yarn" | "bun" | "unknown";

export type Environment =
  | "javascript"
  | "typescript"
  | "react"
  | "react-dom"
  | "ink"
  | "next"
  | "remix"
  | "vitest"
  | "jest"
  | "testing-library";

export type DependencySection =
  | "dependencies"
  | "optionalDependencies"
  | "devDependencies"
  | "peerDependencies";

export interface DependencyDeclaration {
  readonly name: string;
  readonly specifier: string;
  readonly section: DependencySection;
}

export interface WorkspaceInspection {
  readonly name?: string;
  readonly relativeRoot: string;
  readonly canonicalRelativeRoot?: string;
  readonly manifestPath: string;
  readonly sourceFiles: readonly string[];
  /**
   * The workspace's own TypeScript configs. One with TypeScript files and no
   * config has the nearest `tsconfig.json` above it instead, as in an editor.
   */
  readonly tsconfigPaths: readonly string[];
  readonly environments: readonly Environment[];
  readonly dependencyDeclarations: readonly DependencyDeclaration[];
  readonly productionDependencies?: readonly string[];
  readonly developmentDependencies?: readonly string[];
}

export interface RepositoryInspection {
  readonly snapshotRoot: string;
  /** Canonical repository paths exposed through file symlinks in this snapshot. */
  readonly fileSymlinkTargets?: readonly string[];
  /** Discovered physical source files without a declared workspace owner. */
  readonly unownedSourceFiles?: readonly string[];
  /** Source files the checks cannot handle because of a backslash. */
  readonly unsupportedSourceNames?: readonly string[];
  readonly packageManager: PackageManager;
  readonly lockfiles: readonly string[];
  readonly workspaces: readonly WorkspaceInspection[];
}
