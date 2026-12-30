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

export const IGNORED_DIRECTORY_SET: ReadonlySet<string> = new Set(
  IGNORED_DIRECTORY_NAMES,
);

/** True when any `/`-separated segment of the path is an ignored directory name. */
export function hasIgnoredDirectorySegment(path: string): boolean {
  return path.split("/").some((part) => IGNORED_DIRECTORY_SET.has(part));
}
