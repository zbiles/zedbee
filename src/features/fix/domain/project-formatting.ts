import { snapshotIdentity } from "../../../checks/prettier/project-snapshot-identity.js";
import { realpath } from "node:fs/promises";
import { dirname } from "node:path";
import { openProjectFormatter } from "../../../checks/prettier/project-engine.js";
import { resolveProjectPrettierInstallation } from "../../../checks/prettier/project-installation.js";
import type { ProjectFormatterSession } from "../../../checks/prettier/project-session.js";
import { requireProjectPrettierTrust } from "../../../checks/prettier/project-trust.js";
import type { FormattingFixSelection } from "../../../checks/prettier/project-types.js";
import { GitClient } from "../../../core/git/client.js";
import { buildSnapshotPair } from "../../../core/git/snapshot/build.js";
import { SnapshotConstructionCleanupError } from "../../../core/git/snapshot/construction-error.js";
import type { SnapshotPair } from "../../../core/git/snapshot/pair.js";
import {
  type SnapshotError,
  validateReportableSnapshotPath,
} from "../../../core/git/snapshot/path.js";
import { FixPlanIgnoredError, FixPlanStaleError } from "./apply-errors.js";

interface ProjectFormatInput {
  readonly repositoryRoot: string;
  readonly file: string;
  readonly source: string;
  readonly selection: Extract<FormattingFixSelection, { engine: "project" }>;
  readonly signal?: AbortSignal;
  /** Invocation-only consent from the trusted parent, in memory only. */
  readonly projectPrettierTrust?: boolean;
}

/** One staged view and formatter per project, owned until all apply workers settle. */
export class ProjectFixFormattingOwner {
  private snapshot?: SnapshotPair;
  private identity?: string;
  private readonly sessions = new Map<string, ProjectFormatterSession>();
  cleanupFailed = false;
  private temporaryPath: string | undefined;
  primaryFailure?: unknown;
  cleanupCause?: unknown;
  private snapshotFailure?: SnapshotError;

  private async stagedSnapshot(repositoryRoot: string, signal?: AbortSignal) {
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

  async format(input: ProjectFormatInput): Promise<string> {
    // Configuration, helpers, and plugins stay pinned to this staged view;
    // only the explicit source bytes come from the current working file.
    const snapshot = await this.stagedSnapshot(
      input.repositoryRoot,
      input.signal,
    );
    if (this.identity !== input.selection.snapshotIdentity) {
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
    let session = this.sessions.get(input.selection.projectRoot);
    if (session === undefined) {
      session = await openProjectFormatter({
        checkoutRoot: await realpath(input.repositoryRoot),
        snapshotRoot: snapshot.targetDir,
        projectRoot: input.selection.projectRoot,
        installation,
        permit,
        signal: input.signal ?? new AbortController().signal,
      });
      this.sessions.set(input.selection.projectRoot, session);
    }
    const result = await session.format(input.file, input.source);
    if (result.kind === "ignored") {
      throw new FixPlanIgnoredError("The project formatter ignored the file.");
    }
    return result.text;
  }
}
