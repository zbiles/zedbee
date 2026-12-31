import { leavesFolder } from "../../../shared/repository-path.js";
import picomatch from "picomatch";
import { relative } from "node:path";

function pathMatcher(pattern: string): (path: string) => boolean {
  const normalized = pattern.replace(/\/+$/u, "");
  const exact = picomatch(pattern, { dot: true });
  const descendant = picomatch(`${normalized}/**/*`, { dot: true });
  return (path) => exact(path) || descendant(path);
}

/** The filters TypeScript passes to a host's `readDirectory`. */
interface CapturedDirectoryQuery {
  readonly extensions: readonly string[];
  readonly excludes: readonly string[] | undefined;
  readonly includes: readonly string[] | undefined;
  readonly depth: number | undefined;
}

export function filterCapturedCompilerFiles(
  paths: Iterable<string>,
  root: string,
  { extensions, excludes, includes, depth }: CapturedDirectoryQuery,
): string[] {
  const include = (includes?.length ? includes : ["**/*"]).map(pathMatcher);
  const exclude = (excludes ?? []).map(pathMatcher);
  return [...paths].filter((path) => {
    const relativePath = relative(root, path).replaceAll("\\", "/");
    return (
      !leavesFolder(relativePath) &&
      (depth === undefined || relativePath.split("/").length - 1 <= depth) &&
      extensions.some((extension) => path.endsWith(extension)) &&
      include.some((match) => match(relativePath)) &&
      !exclude.some((match) => match(relativePath))
    );
  });
}
