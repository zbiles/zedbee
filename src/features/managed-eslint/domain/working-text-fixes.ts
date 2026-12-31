import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import type {
  ExactFileFixCandidate,
  TextReplacement,
} from "../../../core/checks/contract/fix-candidate.js";
import { captureSnapshotRegistry } from "../../../core/files/capture-snapshot-registry.js";
import { canonicalizeSnapshotRoot } from "../../../core/files/snapshot-root.js";
import { withReplacedSources } from "../../../core/files/source-capture.js";
import type { Finding } from "../../../core/findings/types.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { changedWorkingSources } from "../data/working-sources.js";
import {
  offeredFixes,
  planManagedEslintFixes,
  type ManagedEslintFixInput,
} from "./fix-provider.js";

/** Plans one ESLint batch. A check calls it for each batch it lints. */
export type BatchFixPlanner = (
  input: ManagedEslintFixInput,
) => Promise<readonly ExactFileFixCandidate[]>;

type CheckPlan = (
  planBatch: BatchFixPlanner,
) => Promise<readonly ExactFileFixCandidate[]>;

/**
 * Plans fixes for the staged code. Where a file also has unstaged changes, the
 * check runs again on the working text: an unstaged line can make a fix wrong,
 * such as `const` for a variable that it reassigns.
 */
export async function planFixesWithWorkingText(
  context: CheckRunContext,
  findings: readonly Finding[],
  planCheck: CheckPlan,
): Promise<readonly ExactFileFixCandidate[]> {
  const candidates = await planCheck((input) =>
    planManagedEslintFixes(input, findings),
  );
  const working = await changedWorkingSources(
    context.repositoryRoot,
    new Map(candidates.map(({ file, baseSource }) => [file, baseSource])),
  );
  if (working.size === 0) return candidates;
  const offered = await fixesForWorkingText(context, working, planCheck);
  return candidates.map((candidate) => {
    const source = working.get(candidate.file);
    if (source === undefined) return candidate;
    const fixes = offered.get(candidate.file) ?? [];
    return Object.freeze({
      ...candidate,
      working: Object.freeze({ sha256: sha256Hex(source), fixes }),
    });
  });
}

async function fixesForWorkingText(
  context: CheckRunContext,
  working: ReadonlyMap<string, string>,
  planCheck: CheckPlan,
): Promise<ReadonlyMap<string, readonly TextReplacement[]>> {
  const offered = new Map<string, readonly TextReplacement[]>();
  const root = await canonicalizeSnapshotRoot(context.snapshots.targetDir);
  const registry = await captureSnapshotRegistry(root);
  try {
    await withReplacedSources(registry, working, () =>
      planCheck(async (input) => {
        const files = input.files.filter((file) => working.has(file));
        if (files.length > 0)
          for (const [file, fixes] of await offeredFixes({ ...input, files }))
            offered.set(file, fixes);
        return [];
      }),
    );
  } catch {
    // Unfinished edits may not be analyzable. Their fixes are then left out.
    context.signal.throwIfAborted();
  }
  return offered;
}
