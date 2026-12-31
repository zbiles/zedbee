export const IGNORED_DIRECTORY_NAMES = [
  "node_modules",
  ".venv",
  ".git",
  ".zedbee",
  ".snapshot",
  ".snapshots",
  "generated",
  "vendor",
  "dist",
  "build",
  "coverage",
  ".next",
  "out",
] as const;

/** Ignored folders that never hold a project's own code. */
export const TOOL_DIRECTORY_SET: ReadonlySet<string> = new Set([
  "node_modules",
  ".venv",
  ".git",
  ".zedbee",
  ".snapshot",
  ".snapshots",
] satisfies (typeof IGNORED_DIRECTORY_NAMES)[number][]);

export const IGNORED_DIRECTORY_SET: ReadonlySet<string> = new Set(
  IGNORED_DIRECTORY_NAMES,
);

/** The outermost ignored folder that holds a path, or the path itself. */
export function outermostIgnoredDirectory(path: string): string | undefined {
  const parts = path.split("/");
  const index = parts.findIndex((part) => IGNORED_DIRECTORY_SET.has(part));
  return index === -1 ? undefined : parts.slice(0, index + 1).join("/");
}

/** True when any `/`-separated segment of the path is an ignored directory name. */
export function hasIgnoredDirectorySegment(path: string): boolean {
  return path.split("/").some((part) => IGNORED_DIRECTORY_SET.has(part));
}
