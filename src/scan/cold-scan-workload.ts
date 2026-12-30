import { posix } from "node:path";
import {
  COMPILER_DEPENDENCY,
  TYPESCRIPT_SOURCE,
} from "../checks/compiler/paths.js";
import type { FilePolicyResolver } from "../configuration/file-policy.js";
import type { ChangeSet } from "../git/change-set.js";
import type { GitClient } from "../git/client.js";
import { LIMITS } from "../settings/limits.js";

/** The index listing is bounded and advisory. Unknown or sparse input gets no reference. */
export async function detectColdScanWorkload(
  git: GitClient,
  changeSet: ChangeSet,
  policyForFile: FilePolicyResolver,
  {
    signal,
    outputLimitBytes = LIMITS.git.workloadBytes,
  }: { readonly signal: AbortSignal; readonly outputLimitBytes?: number },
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
    maxOutputBytes: Math.min(LIMITS.git.workloadBytes, outputLimitBytes),
    signal,
  });
  if (!entries.stdout.endsWith("\0")) return undefined;
  const records = entries.stdout.split("\0").filter(Boolean);
  if (
    records.some(
      (record) =>
        !/^(?:100644|100755|120000|160000) [a-f0-9]+ 0\t/u.test(record),
    )
  )
    return undefined;
  const paths = new Set(
    records
      .filter((record) => /^100(?:644|755) /u.test(record))
      .map((record) => record.slice(record.indexOf("\t") + 1)),
  );
  const eligible = candidates.filter(({ path }) => paths.has(path));
  if (!eligible.length) return undefined;
  const roots = [...paths]
    .filter((path) => path.endsWith("/package.json"))
    .map((path) => path.slice(0, -"/package.json".length))
    .filter((root) => paths.has(`${root}/tsconfig.json`));
  const hasRootProject =
    paths.has("package.json") && paths.has("tsconfig.json");
  if (hasRootProject && roots.length > 0) roots.push("");
  if (
    records.length >= 2000 &&
    roots.length >= 2 &&
    eligible.some(({ path }) =>
      roots.some((root) =>
        TYPESCRIPT_SOURCE.test(path)
          ? root === "" || path.startsWith(`${root}/`)
          : posix.dirname(path) === (root || "."),
      ),
    )
  )
    return "multi";
  if (
    records.length >= 10 &&
    records.length <= 2000 &&
    roots.length === 0 &&
    hasRootProject &&
    eligible.some(
      ({ path }) => TYPESCRIPT_SOURCE.test(path) || posix.dirname(path) === ".",
    )
  )
    return "simple";
  return undefined;
}
