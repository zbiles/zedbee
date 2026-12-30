import { isInFolder } from "../../../shared/repository-path.js";
import { posix } from "node:path";
import {
  COMPILER_DEPENDENCY,
  TYPESCRIPT_SOURCE,
} from "../../../core/checks/compiler/paths.js";
import type { FilePolicyResolver } from "../../../core/configuration/file-policy.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import type { GitClient } from "../../../core/git/client.js";
import { LIMITS } from "../../../shared/settings/limits.js";

/** Unmerged or unusual entries make the listing unusable. */
function parseIndex(
  listing: string,
): { paths: ReadonlySet<string>; entryCount: number } | undefined {
  if (!listing.endsWith("\0")) return undefined;
  const records = listing.split("\0").filter(Boolean);
  if (
    records.some(
      (record) =>
        !/^(?:100644|100755|120000|160000) [a-f0-9]+ 0\t/u.test(record),
    )
  )
    return undefined;
  const paths = records
    .filter((record) => /^100(?:644|755) /u.test(record))
    .map((record) => record.slice(record.indexOf("\t") + 1));
  return { paths: new Set(paths), entryCount: records.length };
}

function hasRootProject(paths: ReadonlySet<string>): boolean {
  return paths.has("package.json") && paths.has("tsconfig.json");
}

function nestedProjectRoots(paths: ReadonlySet<string>): string[] {
  return [...paths]
    .filter((path) => path.endsWith("/package.json"))
    .map((path) => path.slice(0, -"/package.json".length))
    .filter((root) => paths.has(`${root}/tsconfig.json`));
}

function affectsProject(path: string, root: string): boolean {
  return TYPESCRIPT_SOURCE.test(path)
    ? isInFolder(root || ".", path)
    : posix.dirname(path) === (root || ".");
}

function isMultiProject(
  paths: ReadonlySet<string>,
  entryCount: number,
  changed: readonly string[],
): boolean {
  const roots = nestedProjectRoots(paths);
  if (roots.length > 0 && hasRootProject(paths)) roots.push("");
  return (
    entryCount >= 2000 &&
    roots.length >= 2 &&
    changed.some((path) => roots.some((root) => affectsProject(path, root)))
  );
}

function isSimpleProject(
  paths: ReadonlySet<string>,
  entryCount: number,
  changed: readonly string[],
): boolean {
  return (
    entryCount >= 10 &&
    entryCount <= 2000 &&
    hasRootProject(paths) &&
    nestedProjectRoots(paths).length === 0 &&
    changed.some((path) => affectsProject(path, ""))
  );
}

/** The index listing is bounded and advisory. Unknown or sparse input gets no reference. */
export async function detectColdScanWorkload(
  git: GitClient,
  changeSet: ChangeSet,
  policyForFile: FilePolicyResolver,
  {
    signal,
    maxOutputBytes = LIMITS.git.workloadBytes,
  }: { readonly signal: AbortSignal; readonly maxOutputBytes?: number },
): Promise<"simple" | "multi" | undefined> {
  if (changeSet.files.size > 100) return undefined;
  const candidates = [...changeSet.files.values()].filter(
    (file) =>
      file.status !== "deleted" &&
      (TYPESCRIPT_SOURCE.test(file.path) ||
        COMPILER_DEPENDENCY.test(posix.basename(file.path))) &&
      policyForFile("types", file.path, "target").severity !== "off",
  );
  if (!candidates.length) return undefined;
  const entries = await git.run(["ls-files", "--stage", "-z"], {
    maxOutputBytes: Math.min(LIMITS.git.workloadBytes, maxOutputBytes),
    signal,
  });
  const index = parseIndex(entries.stdout);
  if (index === undefined) return undefined;
  const { paths, entryCount } = index;
  const eligible = candidates.filter(({ path }) => paths.has(path));
  if (!eligible.length) return undefined;
  const changed = eligible.map(({ path }) => path);
  if (isMultiProject(paths, entryCount, changed)) return "multi";
  return isSimpleProject(paths, entryCount, changed) ? "simple" : undefined;
}
