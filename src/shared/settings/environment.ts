export type EnvironmentVariables = Readonly<Record<string, string | undefined>>;

const FALSE_VALUES = new Set(["", "0", "false", "no", "off"]);

/** Whether a flag variable is switched on; `CI=false` means off. */
function enabled(value: string | undefined): boolean {
  return value !== undefined && !FALSE_VALUES.has(value.trim().toLowerCase());
}

export type CiProvider =
  "github_actions" | "gitlab_ci" | "generic" | "unknown" | undefined;

/**
 * Every environment variable Swarm understands, answered in one place. Code
 * asks a question such as `inCi` instead of reading and parsing a variable.
 */
export class Environment {
  /** The real process environment, read live so tests and hosts can change it. */
  static readonly current = new Environment(process.env);

  constructor(readonly variables: EnvironmentVariables) {}

  get inCi(): boolean {
    return enabled(this.variables.CI);
  }

  /** The CI host, or undefined when no CI host is detected. */
  get ciProvider(): CiProvider {
    const github = enabled(this.variables.GITHUB_ACTIONS);
    const gitlab = enabled(this.variables.GITLAB_CI);
    if (github && gitlab) return "unknown";
    if (github) return "github_actions";
    if (gitlab) return "gitlab_ci";
    if (this.inCi) return "generic";
    return this.variables.ZEDBEE_TELEMETRY_CONTEXT === "ci"
      ? "unknown"
      : undefined;
  }

  get noColor(): boolean {
    return this.variables.NO_COLOR !== undefined;
  }

  get dumbTerminal(): boolean {
    return this.variables.TERM === "dumb";
  }

  get screenReader(): boolean {
    return this.variables.INK_SCREEN_READER === "true";
  }

  get huskyDisabled(): boolean {
    return this.variables.HUSKY === "0";
  }

  get telemetryDisabled(): boolean {
    return (
      this.variables.ZEDBEE_TELEMETRY_DISABLED === "1" ||
      this.variables.DO_NOT_TRACK === "1"
    );
  }

  get updateChecksDisabled(): boolean {
    return (
      this.inCi ||
      this.variables.ZEDBEE_NO_UPDATE_CHECK === "1" ||
      this.variables.NO_UPDATE_NOTIFIER !== undefined
    );
  }

  get startedByClaudeCode(): boolean {
    return this.variables.CLAUDECODE === "1";
  }

  get codexThreadId(): string | undefined {
    return this.variables.CODEX_THREAD_ID;
  }

  /** What Git says started the running hook, such as `pull origin main`. */
  get gitReflogAction(): string {
    return this.variables.GIT_REFLOG_ACTION ?? "";
  }

  /** Object IDs Git exposes as `GITHEAD_<oid>` during an automatic merge. */
  get gitMergeHeads(): readonly string[] {
    const prefix = "GITHEAD_";
    return Object.keys(this.variables)
      .filter((name) => name.startsWith(prefix))
      .map((name) => name.slice(prefix.length));
  }

  get gitAlternateObjectDirectories(): string | undefined {
    return this.variables.GIT_ALTERNATE_OBJECT_DIRECTORIES || undefined;
  }
}
