import type { WorkspaceInspection } from "../../../core/project/types.js";
import type { SnapshotRegistry } from "../../../core/project/snapshot-registry.js";
import { compareCodeUnits } from "../../../shared/compare.js";

interface FrameworkEntrypoints {
  readonly entry: readonly string[];
  readonly ignoreDependencies: readonly string[];
}

const NEXT_ROOT_ENTRIES: readonly RegExp[] = [
  /^next\.config\.(?:js|mjs|cjs|ts|mts)$/u,
  /^(?:src\/)?(?:instrumentation|instrumentation-client|middleware|proxy)\.(?:js|jsx|ts|tsx)$/u,
];
const NEXT_APP_ENTRIES: readonly RegExp[] = [
  /(?:^|\/)(?:page|layout|route|template|default|error|loading|not-found|forbidden|unauthorized)\.(?:js|jsx|ts|tsx)$/u,
  /^(?:global-error|global-not-found)\.(?:js|jsx|ts|tsx)$/u,
  /^(?:\([^/]+\)\/)?(?:manifest|robots)\.(?:js|ts)$/u,
  /(?:^|\/)sitemap\.(?:js|ts)$/u,
  /(?:^|\/)(?:icon|apple-icon|opengraph-image|twitter-image)\.(?:js|jsx|ts|tsx)$/u,
];

/** An app-router route file, outside any private `_folder`. */
function isNextAppEntry(route: string): boolean {
  return (
    !route
      .split("/")
      .slice(0, -1)
      .some((part) => part.startsWith("_")) &&
    NEXT_APP_ENTRIES.some((pattern) => pattern.test(route))
  );
}

/** A workspace-relative path Next.js loads by convention. */
function isNextEntry(path: string, app: string, pages: string): boolean {
  if (
    path === "next-env.d.ts" ||
    NEXT_ROOT_ENTRIES.some((pattern) => pattern.test(path))
  )
    return true;
  if (/\.d\.[cm]?ts$/u.test(path)) return false;
  if (path.startsWith(pages) && /\.(?:js|jsx|ts|tsx)$/u.test(path)) return true;
  return path.startsWith(app) && isNextAppEntry(path.slice(app.length));
}

/** Default framework conventions, derived exclusively from captured owned files. */
export function resolveFrameworkEntrypoints(
  workspace: WorkspaceInspection,
  registry: SnapshotRegistry,
): FrameworkEntrypoints {
  if (!workspace.environments.includes("next"))
    return { entry: [], ignoreDependencies: [] };
  const prefix =
    workspace.relativeRoot === "." ? "" : `${workspace.relativeRoot}/`;
  const router = (name: string): string =>
    registry.resolve(`${prefix}${name}`)?.targetKind === "directory"
      ? name
      : `src/${name}`;
  const app = `${router("app")}/`;
  const pages = `${router("pages")}/`;
  const entry: string[] = [];
  for (const source of workspace.sourceFiles) {
    if (!source.startsWith(prefix)) continue;
    const path = source.slice(prefix.length);
    if (registry.resolve(source)?.targetKind !== "file") continue;
    if (isNextEntry(path, app, pages)) entry.push(path);
  }
  return {
    entry: [...new Set(entry)].sort(compareCodeUnits),
    ignoreDependencies: entry.some((path) => path !== "next-env.d.ts")
      ? ["next"]
      : [],
  };
}
