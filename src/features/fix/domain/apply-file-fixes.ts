import type { FileIdentity } from "../../../core/files/file-identity.js";
import { defined } from "../../../shared/defined.js";
import { AnalyzerJobError } from "../../../core/checks/failures/analyzer-diagnostics.js";
import type { FormatFileFixCandidate } from "../../../core/checks/contract/fix-candidate.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { decodeLosslessUtf8 } from "../../../shared/utf8.js";
import type { ApplyContext } from "./apply-context.js";
import {
  FixPlanIgnoredError,
  FixPlanStaleError,
} from "../contract/apply-errors.js";
import { fixIssue } from "./apply-progress.js";
import { composeExactFixes } from "./exact-edits.js";
import { type FileCandidates, combineExactEdits } from "./file-candidates.js";
import type { FixIssue } from "../contract/types.js";
import { CommittedWriteError } from "../data/write-working-file.js";

interface ObservedWorkingFile {
  readonly working: string;
  readonly identity: FileIdentity;
  readonly workingDigest: string;
}

interface ComposedSource {
  readonly next: string;
  readonly editCount: number;
}

async function observeFile(
  context: ApplyContext,
  group: FileCandidates,
): Promise<ObservedWorkingFile | FixIssue> {
  const { plan, dependencies } = context;
  const preview = plan.workingFiles.get(group.file);
  if (preview === undefined)
    return fixIssue(group, {
      kind: "write",
      message: "Zedbee could not find the working-file preview.",
      remediation: "Build a fresh fix plan and try again.",
    });
  try {
    const observed = await context.observe(plan.repositoryRoot, group.file);
    const workingDigest = sha256Hex(observed.bytes);
    // Check the raw identity before attempting to decode new bytes.
    if (workingDigest !== preview.sha256)
      return fixIssue(group, {
        kind: "stale",
        message: "The working file changed after Zedbee previewed it.",
        remediation: "Build a fresh fix plan and try again.",
      });
    return {
      working: decodeLosslessUtf8(observed.bytes),
      identity: observed.identity,
      workingDigest,
    };
  } catch {
    dependencies.signal?.throwIfAborted();
    return fixIssue(group, {
      kind: "write",
      message: "Zedbee could not safely read the working file.",
      remediation: "Inspect the file path and build a fresh fix plan.",
    });
  }
}

function composeEdits(
  group: FileCandidates,
  working: string,
): ComposedSource | FixIssue {
  const { baseSource, edits, invalid } = combineExactEdits(group.candidates);
  if (invalid)
    return fixIssue(group, {
      kind: "conflict",
      message: "Zedbee found overlapping or incompatible exact fixes.",
      remediation: "Resolve the findings and build a fresh fix plan.",
    });
  if (baseSource === undefined) return { next: working, editCount: 0 };
  const next = composeExactFixes(baseSource, working, edits);
  if (next === undefined)
    return fixIssue(group, {
      kind: "conflict",
      message: "Working changes overlap a managed exact fix.",
      remediation: "Resolve the overlapping edit and build a fresh fix plan.",
    });
  return { next, editCount: edits.length };
}

function formatSource(
  context: ApplyContext,
  candidate: FormatFileFixCandidate,
  source: string,
): Promise<string> {
  const { plan, dependencies } = context;
  const signal =
    dependencies.signal === undefined ? {} : { signal: dependencies.signal };
  const { file } = candidate;
  if (candidate.selection?.engine === "project")
    return context.formatting.format({
      repositoryRoot: plan.repositoryRoot,
      file,
      source,
      selection: candidate.selection,
      ...signal,
      ...(dependencies.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
    });
  return context.format({ file, source, settings: candidate.settings }, signal);
}

/** Record a formatter failure, or rethrow when it ends the whole apply. */
function recordFormatFailure(
  context: ApplyContext,
  group: FileCandidates,
  error: unknown,
): void {
  const { dependencies, formatting, progress } = context;
  if (!(error instanceof FixPlanIgnoredError)) {
    formatting.primaryFailure ??= error;
  }
  dependencies.signal?.throwIfAborted();
  if (
    error instanceof AnalyzerJobError &&
    error.diagnostic.category === "cancellation"
  )
    throw error;
  if (error instanceof FixPlanIgnoredError) {
    progress.leaveUnchanged(group.file);
    return;
  }
  progress.leaveUnchanged(
    group.file,
    error instanceof FixPlanStaleError
      ? fixIssue(group, {
          kind: "stale",
          message:
            "The selected formatting engine or snapshot changed after the plan was built.",
          remediation: "Build a fresh fix plan and re-approve the changes.",
        })
      : fixIssue(group, {
          kind: "format",
          message: "Zedbee could not format the complete working file.",
          remediation: "Fix the formatting error and build a fresh fix plan.",
          diagnostic:
            error instanceof AnalyzerJobError ? error.diagnostic : undefined,
        }),
  );
}

async function writeFixes(
  context: ApplyContext,
  group: FileCandidates,
  observed: ObservedWorkingFile,
  { next, editCount }: ComposedSource,
): Promise<void> {
  const { plan, dependencies, progress } = context;
  try {
    await context.write({
      repositoryRoot: plan.repositoryRoot,
      file: group.file,
      source: next,
      expectedIdentity: observed.identity,
      expectedSha256: observed.workingDigest,
      ...defined({ signal: dependencies.signal }),
    });
    progress.recordChanged(group.file, editCount);
  } catch (error) {
    if (error instanceof CommittedWriteError) {
      progress.recordChanged(group.file, editCount);
      progress.issues.push(
        fixIssue(group, {
          kind: "write",
          message:
            "The working file was replaced, but Zedbee could not confirm directory durability.",
          remediation:
            "Do not retry automatically; inspect the file and filesystem durability before continuing.",
        }),
      );
      return;
    }
    dependencies.signal?.throwIfAborted();
    progress.leaveUnchanged(
      group.file,
      fixIssue(group, {
        kind: "write",
        message: "Zedbee could not safely write the working file.",
        remediation: "Inspect the file and build a fresh fix plan.",
      }),
    );
  }
}

/** Apply every selected fix of one file, or record why it was left alone. */
export async function applyFileFixes(
  context: ApplyContext,
  group: FileCandidates,
): Promise<void> {
  const { dependencies, progress } = context;
  dependencies.signal?.throwIfAborted();
  const observed = await observeFile(context, group);
  if ("kind" in observed) {
    progress.leaveUnchanged(group.file, observed);
    return;
  }
  const composed = composeEdits(group, observed.working);
  if ("kind" in composed) {
    progress.leaveUnchanged(group.file, composed);
    return;
  }
  let { next, editCount } = composed;
  const formatCandidate = group.candidates.find(
    (candidate) => candidate.kind === "format-file",
  );
  if (formatCandidate !== undefined) {
    try {
      next = await formatSource(context, formatCandidate, next);
      editCount += 1;
    } catch (error) {
      recordFormatFailure(context, group, error);
      return;
    }
  }
  dependencies.signal?.throwIfAborted();
  if (next === observed.working) {
    progress.leaveUnchanged(group.file);
    return;
  }
  await writeFixes(context, group, observed, { next, editCount });
}
