import type { Observation } from "../../../core/findings/types.js";
import type { ChangeSet } from "../../../core/git/change-set.js";
import { analyzerIdentity } from "../../../core/findings/attribution/source-identity.js";
import type { ISSUE_TYPES } from "../contract/knip-config.js";

/** Problems with an export, which Knip looks for only in files in use. */
const EXPORT_PROBLEMS: ReadonlySet<string> = new Set<
  (typeof ISSUE_TYPES)[number]
>(["exports", "types", "nsExports", "nsTypes", "duplicates"]);

/**
 * Old problems with exports that Knip left out, because it reported their whole
 * file as unused instead. Without them, the first use of such a file would be
 * blamed for every other export it already had.
 */
export function hiddenExportProblems(
  baseline: readonly Observation[],
  target: readonly Observation[],
  changes: ChangeSet,
): readonly Observation[] {
  const unusedFiles = new Set(
    baseline
      .filter(({ rule }) => rule === "files")
      .map(({ location }) => location?.file),
  );
  if (unusedFiles.size === 0) return [];
  return target.flatMap((observation): Observation[] => {
    const { rule, entity, location } = observation;
    if (
      entity === undefined ||
      location?.startLine === undefined ||
      !EXPORT_PROBLEMS.has(rule) ||
      changes.containsAddedLine(location.file, location.startLine)
    )
      return [];
    const file = changes.files.get(location.file)?.previousPath ?? entity.file;
    if (!unusedFiles.has(file)) return [];
    return [
      {
        ...observation,
        identity: analyzerIdentity(rule, file, entity.name),
        entity: { ...entity, file },
        location: { file },
      },
    ];
  });
}
