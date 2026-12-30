import { dirname, join } from "node:path";
import { execa } from "execa";
import { LIMITS } from "../settings/limits.js";
import { BlobBatchProcess } from "./blob-batch-process.js";
import { type GitDeadline, gitDeadline } from "./deadline.js";
import {
  GitCommandError,
  assertNotAborted,
  assertSuccessfulExit,
} from "./errors.js";
import {
  type ResolvedGitCommand,
  commandEnvironment,
  resolveGitCommand,
} from "./executable.js";
import type { ScanResourcePolicy } from "./resource-policy.js";
import type { GitBlobVisitor } from "./snapshot/batch-object-stream.js";

export interface GitRunOptions {
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  signal?: AbortSignal;
  reject?: boolean;
  maxOutputBytes?: number;
}

export interface GitOutput {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface GitBinaryOutput {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
}

type InjectedGitCommand = (
  args: readonly string[],
  options: Readonly<{ signal?: AbortSignal }>,
) => Promise<GitOutput>;

export interface GitClientOptions {
  environment?: Readonly<Record<string, string>>;
  selectedComparison?: Readonly<{
    indexPath: string;
    baselineCommit: string | null;
    diffBase: string;
    mergeHeads?: readonly string[];
  }>;
  resourcePolicy?: ScanResourcePolicy;
  onSoftTimeout?: () => void;
  runCommand?: InjectedGitCommand;
}

function isOutputLimitExceeded(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "isMaxBuffer" in error &&
    error.isMaxBuffer === true
  );
}

function withoutFinalNewline(value: string): string {
  return value.endsWith("\n") ? value.replace(/\r?\n$/u, "") : value;
}

/** One `execute` call, after its arguments are made inert and its limits resolved. */
interface GitInvocation {
  readonly args: readonly string[];
  readonly options: GitRunOptions;
  readonly binary: boolean;
  readonly deadline: GitDeadline;
  readonly maxOutputBytes: number | undefined;
}

export class GitClient {
  private gitCommand: Promise<ResolvedGitCommand> | undefined;

  constructor(
    readonly repositoryRoot: string,
    private readonly clientOptions: GitClientOptions = {},
  ) {}

  get selectedComparison() {
    return this.clientOptions.selectedComparison;
  }

  /** Per-client binding: never changes the worktree's index or process environment. */
  withSelectedIndex(
    indexPath: string,
    baselineCommit: string | null,
    diffBase: string,
    mergeHeads?: readonly string[],
  ): GitClient {
    const bound = new GitClient(this.repositoryRoot, {
      ...this.clientOptions,
      environment: {
        ...this.clientOptions.environment,
        GIT_INDEX_FILE: indexPath,
      },
      selectedComparison: {
        indexPath,
        baselineCommit,
        diffBase,
        ...(mergeHeads === undefined ? {} : { mergeHeads }),
      },
    });
    // Index binding does not change the repository or trusted executable.
    bound.gitCommand = this.gitCommand;
    return bound;
  }

  /** Per-client variables, layered over any existing binding. */
  withEnvironment(environment: Readonly<Record<string, string>>): GitClient {
    const bound = new GitClient(this.repositoryRoot, {
      ...this.clientOptions,
      environment: { ...this.clientOptions.environment, ...environment },
    });
    bound.gitCommand = this.gitCommand;
    return bound;
  }

  private resolvedGitCommand(): Promise<ResolvedGitCommand> {
    this.gitCommand ??= resolveGitCommand(this.repositoryRoot);
    return this.gitCommand;
  }

  private inertArguments(args: readonly string[]): readonly string[] {
    const selected = this.selectedComparison;
    return [
      "-c",
      "core.fsmonitor=false",
      ...(selected === undefined
        ? []
        : [
            "-c",
            `core.hooksPath=${join(dirname(selected.indexPath), "hooks-disabled")}`,
          ]),
      ...args,
    ];
  }

  private commandContext(
    command: ResolvedGitCommand,
    options: GitRunOptions,
  ): { readonly cwd: string; readonly env: NodeJS.ProcessEnv } {
    return {
      cwd: options.cwd ?? this.repositoryRoot,
      env: commandEnvironment(command.path, {
        ...options.env,
        ...this.clientOptions.environment,
      }),
    };
  }

  /** The injected command runner stands in for the Git child process. */
  private async runInjected(
    runCommand: InjectedGitCommand,
    { args, binary, deadline, maxOutputBytes }: GitInvocation,
  ): Promise<GitOutput | GitBinaryOutput> {
    const output = await runCommand(args, { signal: deadline.signal });
    deadline.check(
      maxOutputBytes !== undefined &&
        [output.stdout, output.stderr].some(
          (value) => Buffer.byteLength(value) > maxOutputBytes,
        ),
    );
    return binary
      ? { ...output, stdout: Buffer.from(output.stdout, "utf8") }
      : output;
  }

  private async runProcess({
    args,
    options,
    binary,
    deadline,
    maxOutputBytes,
  }: GitInvocation): Promise<GitOutput | GitBinaryOutput> {
    const command = await this.resolvedGitCommand();
    const result = await execa(command.executable, args, {
      ...this.commandContext(command, options),
      reject: false,
      shell: false,
      stdin: "ignore",
      forceKillAfterDelay: LIMITS.processes.terminationGraceMs,
      extendEnv: false,
      ...(maxOutputBytes === undefined ? {} : { maxBuffer: maxOutputBytes }),
      cancelSignal: deadline.signal,
      encoding: "buffer",
      stripFinalNewline: false,
    });
    deadline.check(isOutputLimitExceeded(result), result.isCanceled);

    const stdout = Buffer.from(result.stdout as Uint8Array);
    const stderr = Buffer.from(result.stderr as Uint8Array).toString("utf8");
    const exitCode = result.exitCode ?? -1;
    return binary
      ? { stdout, stderr, exitCode }
      : {
          stdout: withoutFinalNewline(stdout.toString("utf8")),
          stderr: withoutFinalNewline(stderr),
          exitCode,
        };
  }

  private async execute(
    args: readonly string[],
    options: GitRunOptions,
    binary: boolean,
  ): Promise<GitOutput | GitBinaryOutput> {
    assertNotAborted(options.signal);
    const { runCommand, resourcePolicy } = this.clientOptions;
    const deadline = gitDeadline(this.clientOptions, options.signal);
    const invocation: GitInvocation = {
      args: this.inertArguments(args),
      options,
      binary,
      deadline,
      maxOutputBytes:
        options.maxOutputBytes ?? resourcePolicy?.gitOutputLimitBytes,
    };
    try {
      const output = await (runCommand === undefined
        ? this.runProcess(invocation)
        : this.runInjected(runCommand, invocation));
      if (options.reject ?? true) assertSuccessfulExit(output.exitCode);
      return output;
    } catch (error) {
      if (error instanceof GitCommandError) {
        throw error;
      }
      deadline.check(isOutputLimitExceeded(error));
      throw new GitCommandError(
        "GIT_COMMAND_FAILED",
        "Git command could not be started.",
      );
    } finally {
      deadline.close();
    }
  }

  run(
    args: readonly string[],
    options: GitRunOptions = {},
  ): Promise<GitOutput> {
    return this.execute(args, options, false) as Promise<GitOutput>;
  }

  runBytes(
    args: readonly string[],
    options: GitRunOptions = {},
  ): Promise<GitBinaryOutput> {
    return this.execute(args, options, true) as Promise<GitBinaryOutput>;
  }

  async streamBlobs(
    objectIds: readonly string[],
    visit: GitBlobVisitor,
    options: GitRunOptions = {},
  ): Promise<void> {
    assertNotAborted(options.signal);
    if (objectIds.length === 0) return;

    const command = await this.resolvedGitCommand();
    assertNotAborted(options.signal);
    const process = new BlobBatchProcess({
      ...this.commandContext(command, options),
      executable: command.executable,
      args: this.inertArguments(["cat-file", "--batch"]),
      objectIds,
      visit,
      diagnosticLimit:
        options.maxOutputBytes ??
        this.clientOptions.resourcePolicy?.gitOutputLimitBytes ??
        LIMITS.git.diagnosticBytes,
    });
    await process.settle(gitDeadline(this.clientOptions, options.signal));
  }

  tryRun(
    args: readonly string[],
    options: Omit<GitRunOptions, "reject"> = {},
  ): Promise<GitOutput> {
    return this.run(args, { ...options, reject: false });
  }
}
