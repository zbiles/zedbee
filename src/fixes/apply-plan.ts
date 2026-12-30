import { freezeResult } from "../shared/freeze-result.js";
import { createHash } from "node:crypto";
import {
  createLocalAnalyzerExecutor,
  type AnalyzerExecutor,
} from "../checks/runner/executor.js";
import { withAnalyzerExecutionSession } from "../checks/runner/session.js";
import {
  AnalysisSessionCleanupError,
  retainCleanupFailure,
} from "../scan/analysis-failure.js";
import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { GitClient } from "../git/client.js";
import { buildSnapshotPair } from "../git/snapshot/build.js";
import { type SnapshotError } from "../git/snapshot/path.js";
import { SnapshotConstructionCleanupError } from "../git/snapshot/construction-error.js";
import { type SnapshotPair } from "../git/snapshot/pair.js";
import { validateReportableSnapshotPath } from "../git/snapshot/path.js";
import { decodeLosslessUtf8 } from "../shared/utf8.js";
import { compareCodeUnits } from "../shared/compare.js";
import { composeExactFixes, exactFixesOverlap } from "./exact-edits.js";
import { formatWorkingSource } from "../checks/prettier/fix-provider.js";
import type { FormattingFixSelection } from "../checks/prettier/project-types.js";
import {
  openProjectFormatter,
  resolveProjectPrettierInstallation,
  snapshotIdentity,
  type ProjectFormatterSession,
} from "../checks/prettier/project-engine.js";
import { requireProjectPrettierTrust } from "../checks/prettier/project-trust.js";
import {
  AnalyzerJobError,
  sanitizeAnalyzerDiagnostic,
} from "../checks/results/diagnostics.js";
import { type AnalyzerDiagnostic } from "../findings/analyzer-diagnostic.js";
import {
  CommittedWriteError,
  writeWorkingFile,
  observeWorkingFile,
  type WorkingFileIdentity,
  type WriteWorkingFileRequest,
} from "./write-working-file.js";
import type { FixIssue, FixResult, PreparedFixPlan } from "./types.js";
import type {
  CheckFixCandidate,
  ExactFixEdit,
  FixableCheckId,
  FormatFileFixCandidate,
} from "../checks/results/fix-candidate.js";

export interface ApplyFixPlanDependencies {
  readonly executor?: AnalyzerExecutor;
  readonly signal?: AbortSignal;
  /**
   * Parent-owned invocation-only consent for project Prettier, carried in
   * memory from the fix command; it is never serialized into the plan.
   */
  readonly projectPrettierTrust?: boolean;
  observeWorkingFile?: typeof observeWorkingFile;
  writeWorkingFile?(request: WriteWorkingFileRequest): Promise<void>;
  formatWorkingSource?: typeof formatWorkingSource;
}

interface ExactEdit extends ExactFixEdit {
  readonly checkId: "lint" | "reactCorrectness";
}

class FixPlanStaleError extends Error {
  readonly kind = "stale";
}

class FixPlanIgnoredError extends Error {
  readonly kind = "ignored";
}

/** Cancellation after publication must retain source-free write progress. */
export class FixApplyInterruptedError extends Error {
  constructor(readonly result: FixResult) {
    super("Zedbee fix was interrupted after a working file changed.");
    this.name = "FixApplyInterruptedError";
  }
}

/** Cleanup failure carries source-free apply progress to command callers. */
export class FixApplyCleanupError extends AnalysisSessionCleanupError {
  readonly result?: FixResult;

  constructor(temporaryPath?: string, result?: FixResult, primary?: unknown) {
    super(
      temporaryPath,
      primary === undefined
        ? undefined
        : {
            cause: primary,
            primaryFailure: {
              code: "FIX_APPLY_FAILED",
              message: "Zedbee could not complete the managed fix.",
              remediation:
                "Review any applied changes before building a fresh fix plan.",
            },
          },
    );
    this.name = "FixApplyCleanupError";
    if (result !== undefined) this.result = result;
  }
}

/** One staged view and formatter per project, owned until all apply workers settle. */
class ProjectFixFormattingOwner {
  snapshot?: SnapshotPair;
  identity?: string;
  readonly sessions = new Map<string, ProjectFormatterSession>();
  cleanupFailed = false;
  temporaryPath: string | undefined;
  primaryFailure?: unknown;
  cleanupCause?: unknown;
  snapshotFailure?: SnapshotError;

  async stagedSnapshot(repositoryRoot: string, signal?: AbortSignal) {
    if (this.snapshotFailure !== undefined) throw this.snapshotFailure;
    if (this.snapshot === undefined) {
      try {
        this.snapshot = await buildSnapshotPair(
          repositoryRoot,
          new GitClient(repositoryRoot),
          signal,
        );
        this.temporaryPath = dirname(this.snapshot.targetDir);
      } catch (error) {
        if (error instanceof SnapshotConstructionCleanupError) {
          this.cleanupFailed = true;
          this.temporaryPath = error.temporaryPath;
          this.snapshotFailure = error.constructionError;
          this.primaryFailure ??= error.constructionError;
          throw error.constructionError;
        }
        throw error;
      }
    }
    this.identity ??= await snapshotIdentity(this.snapshot.targetDir);
    return this.snapshot;
  }

  async closeFormatters(): Promise<boolean> {
    let closed = true;
    const outcomes = await Promise.allSettled(
      [...this.sessions.values()].map((session) => session.close()),
    );
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") continue;
      closed = false;
      this.cleanupFailed = true;
      this.cleanupCause ??= outcome.reason;
    }
    return closed;
  }

  async cleanupSnapshot(workersClosed: boolean): Promise<void> {
    if (this.snapshot === undefined) return;
    if (!workersClosed) {
      this.cleanupFailed = true;
      return;
    }
    try {
      await this.snapshot.cleanup();
    } catch (error) {
      this.cleanupFailed = true;
      this.cleanupCause ??= error;
    }
  }

  reportablePath(): string | undefined {
    try {
      return validateReportableSnapshotPath(this.temporaryPath ?? "");
    } catch {
      return undefined;
    }
  }
}

async function formatProjectWorkingFile(
  input: {
    readonly repositoryRoot: string;
    readonly file: string;
    readonly source: string;
    readonly selection: Extract<FormattingFixSelection, { engine: "project" }>;
    readonly signal?: AbortSignal;
    /** Invocation-only consent from the trusted parent, in memory only. */
    readonly projectPrettierTrust?: boolean;
  },
  owner: ProjectFixFormattingOwner,
): Promise<string> {
  // Configuration, helpers, and plugins stay pinned to this staged view;
  // only the explicit source bytes come from the current working file.
  const snapshot = await owner.stagedSnapshot(
    input.repositoryRoot,
    input.signal,
  );
  if (owner.identity !== input.selection.snapshotIdentity) {
    throw new FixPlanStaleError("The selected formatting snapshot changed.");
  }
  const installation = await resolveProjectPrettierInstallation(
    input.repositoryRoot,
    input.selection.projectRoot,
    snapshot.targetDir,
  );
  if (installation.identity !== input.selection.installationIdentity) {
    throw new FixPlanStaleError("The project Prettier installation changed.");
  }
  const permit = await requireProjectPrettierTrust(
    input.repositoryRoot,
    input.selection.projectRoot,
    input.projectPrettierTrust === true,
  );
  let session = owner.sessions.get(input.selection.projectRoot);
  if (session === undefined) {
    session = await openProjectFormatter({
      checkoutRoot: await realpath(input.repositoryRoot),
      snapshotRoot: snapshot.targetDir,
      projectRoot: input.selection.projectRoot,
      installation,
      permit,
      signal: input.signal ?? new AbortController().signal,
    });
    owner.sessions.set(input.selection.projectRoot, session);
  }
  const result = await session.format(input.file, input.source);
  if (result.kind === "ignored") {
    throw new FixPlanIgnoredError("The project formatter ignored the file.");
  }
  return result.text;
}

interface FileCandidates {
  readonly file: string;
  readonly candidates: readonly CheckFixCandidate[];
}

function digest(source: Buffer): string {
  return createHash("sha256").update(source).digest("hex");
}

function issue(
  kind: FixIssue["kind"],
  file: string,
  checkIds: readonly FixableCheckId[],
  message: string,
  remediation: string,
  diagnostic?: AnalyzerDiagnostic,
): FixIssue {
  return Object.freeze({
    kind,
    ...(diagnostic === undefined
      ? {}
      : { diagnostic: sanitizeAnalyzerDiagnostic(diagnostic) }),
    file,
    checkIds: Object.freeze([...new Set(checkIds)].sort(compareCodeUnits)),
    message,
    remediation,
  });
}

function groupCandidates(
  candidates: readonly CheckFixCandidate[],
): readonly FileCandidates[] {
  const grouped = new Map<string, CheckFixCandidate[]>();
  for (const candidate of candidates) {
    const group = grouped.get(candidate.file);
    if (group === undefined) grouped.set(candidate.file, [candidate]);
    else group.push(candidate);
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([file, groupedCandidates]) => ({
      file,
      candidates: groupedCandidates,
    }));
}

function checkIds(
  candidates: readonly CheckFixCandidate[],
): readonly FixableCheckId[] {
  return candidates.map((candidate) => candidate.checkId);
}

function exactEdits(candidates: readonly CheckFixCandidate[]): {
  readonly baseSource: string | undefined;
  readonly edits: readonly ExactEdit[];
  readonly invalid: boolean;
} {
  const exact = candidates.filter(
    (candidate) => candidate.kind === "exact-file",
  );
  if (exact.length === 0)
    return { baseSource: undefined, edits: [], invalid: false };
  const baseSource = exact[0]!.baseSource;
  const edits = exact
    .flatMap((candidate) =>
      candidate.edits.map((edit) => ({ ...edit, checkId: candidate.checkId })),
    )
    .sort(
      (left, right) =>
        left.start - right.start ||
        left.end - right.end ||
        compareCodeUnits(left.findingId, right.findingId),
    );
  const invalid =
    exact.some((candidate) => candidate.baseSource !== baseSource) ||
    edits.some(
      (edit, index) => index > 0 && exactFixesOverlap(edits[index - 1]!, edit),
    );
  return { baseSource, edits, invalid };
}

interface ApplyFixProgress {
  readonly changedFiles: string[];
  readonly unchangedFiles: string[];
  readonly issues: FixIssue[];
  appliedFixes: number;
}

function completedFixResult(
  progress: ApplyFixProgress,
  interrupted = false,
): FixResult {
  return freezeResult({
    exitCode:
      progress.issues.length === 0 && !interrupted
        ? (0 as const)
        : (1 as const),
    appliedFixes: progress.appliedFixes,
    changedFiles: [...progress.changedFiles].sort(compareCodeUnits),
    unchangedFiles: [...progress.unchangedFiles].sort(compareCodeUnits),
    issues: [...progress.issues].sort(
      (left, right) =>
        compareCodeUnits(left.file, right.file) ||
        compareCodeUnits(left.kind, right.kind),
    ),
  });
}

export async function applyFixPlan(
  plan: PreparedFixPlan,
  dependencies: ApplyFixPlanDependencies = {},
): Promise<FixResult> {
  dependencies.signal?.throwIfAborted();
  const executor = dependencies.executor ?? createLocalAnalyzerExecutor();
  const formatting = new ProjectFixFormattingOwner();
  const progress: ApplyFixProgress = {
    changedFiles: [],
    unchangedFiles: [],
    issues: [],
    appliedFixes: 0,
  };
  let session: Awaited<ReturnType<AnalyzerExecutor["openSession"]>> | undefined;
  let primary: unknown;
  let failed = false;
  let result: FixResult | undefined;
  let workersClosed = false;
  let workerCleanupFailure: unknown;
  try {
    session = await executor.openSession();
    result = await withAnalyzerExecutionSession(session, () =>
      applyWithinSession(plan, dependencies, formatting, progress),
    );
  } catch (error) {
    primary = error;
    failed = true;
  } finally {
    workersClosed = await formatting.closeFormatters();
    try {
      await session?.close();
    } catch (error) {
      workersClosed = false;
      workerCleanupFailure ??= error;
    }
    if (dependencies.executor === undefined) {
      try {
        await executor.close();
      } catch (error) {
        workersClosed = false;
        workerCleanupFailure ??= error;
      }
    }
    await formatting.cleanupSnapshot(workersClosed);
  }
  // Cancellation can arrive while cleanup is settling. Keep its identity and
  // attach the safe cleanup diagnosis without losing a completed write result.
  if (!failed && dependencies.signal?.aborted) {
    primary = dependencies.signal.reason;
    failed = true;
  }
  if (formatting.cleanupFailed || !workersClosed) {
    const cleanup = new FixApplyCleanupError(
      formatting.reportablePath(),
      result ?? completedFixResult(progress, failed),
      failed
        ? primary
        : (formatting.primaryFailure ??
            formatting.cleanupCause ??
            workerCleanupFailure),
    );
    throw failed ? retainCleanupFailure(primary, cleanup) : cleanup;
  }
  if (failed) {
    if (dependencies.signal?.aborted && progress.changedFiles.length > 0)
      throw new FixApplyInterruptedError(completedFixResult(progress, true));
    throw primary;
  }
  return result!;
}

interface ApplyContext {
  readonly plan: PreparedFixPlan;
  readonly dependencies: ApplyFixPlanDependencies;
  readonly formatting: ProjectFixFormattingOwner;
  readonly progress: ApplyFixProgress;
  readonly observe: typeof observeWorkingFile;
  readonly write: (request: WriteWorkingFileRequest) => Promise<void>;
  readonly format: typeof formatWorkingSource;
}

interface ObservedWorkingFile {
  readonly working: string;
  readonly identity: WorkingFileIdentity;
  readonly workingDigest: string;
}

function leaveUnchanged(
  progress: ApplyFixProgress,
  file: string,
  fileIssue?: FixIssue,
): void {
  progress.unchangedFiles.push(file);
  if (fileIssue !== undefined) progress.issues.push(fileIssue);
}

function recordSkippedPlan(
  plan: PreparedFixPlan,
  progress: ApplyFixProgress,
): void {
  for (const item of plan.publicPlan.items) {
    if (item.status !== "skipped") continue;
    progress.issues.push(
      issue(
        "conflict",
        item.file,
        [item.checkId],
        item.reason ?? "Zedbee skipped a managed exact fix.",
        "Resolve the overlapping edit and build a fresh fix plan.",
      ),
    );
  }
  for (const file of plan.publicPlan.files) {
    if ((file.skippedFixes ?? 0) > 0 && (file.applicableFixes ?? 0) === 0) {
      progress.unchangedFiles.push(file.path);
    }
  }
}

async function observeGroup(
  context: ApplyContext,
  group: FileCandidates,
  ids: readonly FixableCheckId[],
): Promise<ObservedWorkingFile | undefined> {
  const { plan, dependencies, progress } = context;
  const preview = plan.workingFiles.get(group.file);
  if (preview === undefined) {
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "write",
        group.file,
        ids,
        "Zedbee could not find the working-file preview.",
        "Build a fresh fix plan and try again.",
      ),
    );
    return undefined;
  }
  let working: string;
  let identity: WorkingFileIdentity;
  let workingDigest: string;
  try {
    const observed = await context.observe(plan.repositoryRoot, group.file);
    workingDigest = digest(observed.bytes);
    // Check the raw identity before attempting to decode new bytes.
    working =
      workingDigest === preview.sha256
        ? decodeLosslessUtf8(observed.bytes)
        : "";
    identity = observed.identity;
  } catch {
    dependencies.signal?.throwIfAborted();
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "write",
        group.file,
        ids,
        "Zedbee could not safely read the working file.",
        "Inspect the file path and build a fresh fix plan.",
      ),
    );
    return undefined;
  }
  if (workingDigest !== preview.sha256) {
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "stale",
        group.file,
        ids,
        "The working file changed after Zedbee previewed it.",
        "Build a fresh fix plan and try again.",
      ),
    );
    return undefined;
  }
  return { working, identity, workingDigest };
}

function composeGroup(
  progress: ApplyFixProgress,
  group: FileCandidates,
  ids: readonly FixableCheckId[],
  working: string,
): { readonly next: string; readonly editCount: number } | undefined {
  const exact = exactEdits(group.candidates);
  if (exact.invalid) {
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "conflict",
        group.file,
        ids,
        "Zedbee found overlapping or incompatible exact fixes.",
        "Resolve the findings and build a fresh fix plan.",
      ),
    );
    return undefined;
  }
  if (exact.baseSource === undefined) {
    return { next: working, editCount: exact.edits.length };
  }
  const composed = composeExactFixes(exact.baseSource, working, exact.edits);
  if (composed === undefined) {
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "conflict",
        group.file,
        ids,
        "Working changes overlap a managed exact fix.",
        "Resolve the overlapping edit and build a fresh fix plan.",
      ),
    );
    return undefined;
  }
  return { next: composed, editCount: exact.edits.length };
}

function formatGroup(
  context: ApplyContext,
  group: FileCandidates,
  formatCandidate: FormatFileFixCandidate,
  source: string,
): Promise<string> {
  const { plan, dependencies } = context;
  if (formatCandidate.selection?.engine === "project") {
    return formatProjectWorkingFile(
      {
        repositoryRoot: plan.repositoryRoot,
        file: group.file,
        source,
        selection: formatCandidate.selection,
        ...(dependencies.signal === undefined
          ? {}
          : { signal: dependencies.signal }),
        ...(dependencies.projectPrettierTrust === true
          ? { projectPrettierTrust: true }
          : {}),
      },
      context.formatting,
    );
  }
  return context.format(
    {
      file: group.file,
      source,
      settings: formatCandidate.settings,
    },
    dependencies.signal === undefined ? {} : { signal: dependencies.signal },
  );
}

function recordFormatFailure(
  context: ApplyContext,
  group: FileCandidates,
  ids: readonly FixableCheckId[],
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
    leaveUnchanged(progress, group.file);
    return;
  }
  if (error instanceof FixPlanStaleError) {
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "stale",
        group.file,
        ids,
        "The selected formatting engine or snapshot changed after the plan was built.",
        "Build a fresh fix plan and re-approve the changes.",
      ),
    );
    return;
  }
  leaveUnchanged(
    progress,
    group.file,
    issue(
      "format",
      group.file,
      ids,
      "Zedbee could not format the complete working file.",
      "Fix the formatting error and build a fresh fix plan.",
      error instanceof AnalyzerJobError ? error.diagnostic : undefined,
    ),
  );
}

async function writeGroup(
  context: ApplyContext,
  group: FileCandidates,
  ids: readonly FixableCheckId[],
  next: string,
  observed: ObservedWorkingFile,
  fixes: number,
): Promise<void> {
  const { plan, dependencies, progress } = context;
  try {
    await context.write({
      repositoryRoot: plan.repositoryRoot,
      file: group.file,
      source: next,
      expectedIdentity: observed.identity,
      expectedSha256: observed.workingDigest,
      ...(dependencies.signal === undefined
        ? {}
        : { signal: dependencies.signal }),
    });
    progress.changedFiles.push(group.file);
    progress.appliedFixes += fixes;
  } catch (error) {
    if (error instanceof CommittedWriteError) {
      progress.changedFiles.push(group.file);
      progress.appliedFixes += fixes;
      progress.issues.push(
        issue(
          "write",
          group.file,
          ids,
          "The working file was replaced, but Zedbee could not confirm directory durability.",
          "Do not retry automatically; inspect the file and filesystem durability before continuing.",
        ),
      );
      return;
    }
    dependencies.signal?.throwIfAborted();
    leaveUnchanged(
      progress,
      group.file,
      issue(
        "write",
        group.file,
        ids,
        "Zedbee could not safely write the working file.",
        "Inspect the file and build a fresh fix plan.",
      ),
    );
  }
}

async function applyGroup(
  context: ApplyContext,
  group: FileCandidates,
): Promise<void> {
  const { dependencies, progress } = context;
  dependencies.signal?.throwIfAborted();
  const ids = checkIds(group.candidates);
  const observed = await observeGroup(context, group, ids);
  if (observed === undefined) return;
  const composed = composeGroup(progress, group, ids, observed.working);
  if (composed === undefined) return;
  let next = composed.next;
  const formatCandidate = group.candidates.find(
    (candidate): candidate is FormatFileFixCandidate =>
      candidate.kind === "format-file",
  );
  if (formatCandidate !== undefined) {
    try {
      next = await formatGroup(context, group, formatCandidate, next);
    } catch (error) {
      recordFormatFailure(context, group, ids, error);
      return;
    }
  }
  dependencies.signal?.throwIfAborted();
  if (next === observed.working) {
    leaveUnchanged(progress, group.file);
    return;
  }
  await writeGroup(
    context,
    group,
    ids,
    next,
    observed,
    composed.editCount + (formatCandidate === undefined ? 0 : 1),
  );
}

async function applyWithinSession(
  plan: PreparedFixPlan,
  dependencies: ApplyFixPlanDependencies,
  formatting: ProjectFixFormattingOwner,
  progress: ApplyFixProgress,
): Promise<FixResult> {
  dependencies.signal?.throwIfAborted();
  recordSkippedPlan(plan, progress);
  const context: ApplyContext = {
    plan,
    dependencies,
    formatting,
    progress,
    observe: dependencies.observeWorkingFile ?? observeWorkingFile,
    write: (request) =>
      dependencies.writeWorkingFile === undefined
        ? writeWorkingFile(request)
        : dependencies.writeWorkingFile(request),
    format: dependencies.formatWorkingSource ?? formatWorkingSource,
  };
  for (const group of groupCandidates(plan.candidates)) {
    await applyGroup(context, group);
  }
  dependencies.signal?.throwIfAborted();
  return completedFixResult(progress);
}
