import type { CheckId } from "./check-ids.js";

export interface CheckDefinition {
  /** Name shown for the check itself. */
  readonly label: string;
  /** Name shown for the tool that produced a finding. */
  readonly tool: string;
  /** Package or service named in analyzer diagnostics. */
  readonly engine: string;
  /** What a committed-range scan says this check looked at. */
  readonly rangeScope: string;
  /** Smallest profile that turns the check on; larger profiles include it. */
  readonly profile: "fast" | "recommended" | "thorough";
  /** Whether one run covers the repository or a single workspace. */
  readonly target: "repository" | "workspace";
  /**
   * How much source a result depends on. "file" needs only that file's text.
   * "file-in-project" selects files one by one but may read project context.
   */
  readonly unit: "file" | "file-in-project" | "project";
  readonly executionClass: "lightweight" | "project-analysis" | "network";
  /** Files the check can report on. Their policies decide whether it runs. */
  readonly workspaceFiles: readonly (
    "manifest" | "tsconfig" | "source" | "javascript" | "typescript"
  )[];
  /** Inputs outside this declaration make observation caching ineligible. */
  readonly observationInputs:
    "snapshot-only" | "installed-dependencies" | "disabled";
  /** Runs ESLint with @typescript-eslint/parser inside an analyzer worker. */
  readonly typescriptParser: boolean;
  /** Analyzer messages can quote project source. */
  readonly messagesQuoteSource: boolean;

  // Traits below are left out when the usual behavior applies.

  /** Compares both snapshots itself, so its findings arrive attributed. */
  readonly output?: "attributed-result";
  /** Reads more than supported source: any changed file, or lockfiles. */
  readonly files?: "any" | "lockfiles";
  /** Also reads changed files in folders like dist and vendor. */
  readonly readsIgnoredDirectories?: true;
  /** Uses the TypeScript compiler: always, or only for type-aware rules. */
  readonly compiler?: "program" | "typed-rules";
  /** What a finding's metric means, and so which policy limit it obeys. */
  readonly metric?: "complexity" | "cloned-share" | "severity";
  /** What a finding's entity names: a function, or an analyzer's own id. */
  readonly entity?: "syntax" | "analyzer";
  /** Starts from configured and framework entry points. */
  readonly entryPoints?: true;
  /** Rules whose findings follow source that moves, even within a file. */
  readonly movableRules?: readonly string[];
  /** Always pairs findings by where they are, not only in merges. */
  readonly pairsByLocation?: true;
  /** Pairs findings by what was found, wherever it is. */
  readonly pairsByValue?: true;
  /** Source shown beside a finding must be hidden. */
  readonly redactsSource?: true;
  /** Error findings are listed ahead of ordinary ones. */
  readonly urgent?: true;
  /** How `zedbee fix` repairs a finding. */
  readonly fixes?: "exact-file" | "format-file";
  /** The project tool that can run in place of the managed one. */
  readonly projectEngine?: "eslint" | "prettier";
  /** Turned off by choosing the project's own ESLint. */
  readonly replacedByProjectEslint?: true;
  /** Name shown in setup when the id alone would be unclear. */
  readonly setupLabel?: string;
}

/**
 * Facts about every check, in one place. Adding a check starts here: lists
 * elsewhere are derived from these fields with `checksWhere`. Keep this module
 * free of analyzer imports so controller code can load it cheaply.
 */
export const CHECK_DEFINITIONS = Object.freeze({
  formatting: {
    label: "Formatting",
    tool: "Prettier",
    engine: "prettier",
    rangeScope: "Selected source files and formatting configuration.",
    profile: "fast",
    target: "repository",
    unit: "file-in-project",
    executionClass: "lightweight",
    workspaceFiles: ["manifest", "source", "tsconfig"],
    observationInputs: "disabled",
    typescriptParser: false,
    messagesQuoteSource: false,
    output: "attributed-result",
    files: "any",
    fixes: "format-file",
    projectEngine: "prettier",
  },
  lint: {
    label: "Lint",
    tool: "ESLint",
    engine: "eslint",
    rangeScope:
      "Selected source files; lint configuration and dependencies may also be read.",
    profile: "fast",
    target: "workspace",
    unit: "file-in-project",
    executionClass: "project-analysis",
    workspaceFiles: ["javascript"],
    observationInputs: "installed-dependencies",
    typescriptParser: true,
    messagesQuoteSource: true,
    compiler: "typed-rules",
    fixes: "exact-file",
    projectEngine: "eslint",
  },
  types: {
    label: "TypeScript",
    tool: "TypeScript",
    engine: "typescript",
    rangeScope: "Type diagnostics for affected files and their dependents.",
    profile: "recommended",
    target: "workspace",
    unit: "project",
    executionClass: "project-analysis",
    workspaceFiles: ["typescript"],
    observationInputs: "installed-dependencies",
    typescriptParser: false,
    messagesQuoteSource: true,
    compiler: "program",
  },
  cyclomaticComplexity: {
    label: "Cyclomatic complexity",
    tool: "ESLint",
    engine: "eslint",
    rangeScope: "Selected source files for complexity analysis.",
    profile: "fast",
    target: "workspace",
    unit: "file",
    executionClass: "lightweight",
    workspaceFiles: ["javascript"],
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: false,
    metric: "complexity",
    entity: "syntax",
  },
  readabilityComplexity: {
    label: "Readability complexity",
    tool: "ESLint",
    engine: "eslint",
    rangeScope: "Selected source files for complexity analysis.",
    profile: "fast",
    target: "workspace",
    unit: "file",
    executionClass: "lightweight",
    workspaceFiles: ["javascript"],
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: false,
    metric: "complexity",
    entity: "syntax",
  },
  structuralSecurity: {
    label: "Structural security",
    tool: "ast-grep",
    engine: "@ast-grep/napi",
    rangeScope: "Selected source files for structural analysis.",
    profile: "fast",
    target: "workspace",
    unit: "file",
    executionClass: "lightweight",
    workspaceFiles: ["javascript"],
    observationInputs: "snapshot-only",
    typescriptParser: false,
    messagesQuoteSource: false,
    urgent: true,
    pairsByLocation: true,
  },
  secrets: {
    label: "Secrets",
    tool: "Secretlint",
    engine: "@secretlint/core",
    rangeScope: "Selected changed content and relevant baseline content.",
    profile: "recommended",
    target: "repository",
    unit: "file",
    executionClass: "project-analysis",
    workspaceFiles: [],
    observationInputs: "disabled",
    typescriptParser: false,
    messagesQuoteSource: false,
    files: "any",
    readsIgnoredDirectories: true,
    redactsSource: true,
    urgent: true,
    pairsByValue: true,
  },
  duplication: {
    label: "Duplication",
    tool: "jscpd",
    engine: "jscpd",
    rangeScope: "Workspace source files are compared for duplication.",
    profile: "thorough",
    target: "workspace",
    unit: "project",
    executionClass: "project-analysis",
    workspaceFiles: ["source"],
    observationInputs: "snapshot-only",
    typescriptParser: false,
    messagesQuoteSource: false,
    metric: "cloned-share",
  },
  dependencyArchitecture: {
    label: "Dependency architecture",
    tool: "dependency-cruiser",
    engine: "dependency-cruiser",
    rangeScope: "Workspace source and dependency graph inputs.",
    profile: "thorough",
    target: "workspace",
    unit: "project",
    executionClass: "project-analysis",
    workspaceFiles: ["javascript"],
    observationInputs: "snapshot-only",
    typescriptParser: false,
    messagesQuoteSource: true,
  },
  deadCode: {
    label: "Dead code",
    tool: "Knip",
    engine: "knip",
    rangeScope: "Workspace project graph and dependency inputs.",
    profile: "thorough",
    target: "workspace",
    unit: "project",
    executionClass: "project-analysis",
    workspaceFiles: ["manifest", "javascript"],
    observationInputs: "installed-dependencies",
    typescriptParser: false,
    messagesQuoteSource: true,
    entity: "analyzer",
    entryPoints: true,
  },
  reactCorrectness: {
    label: "React correctness",
    tool: "ESLint",
    engine: "eslint",
    rangeScope: "Selected source files for React analysis.",
    profile: "fast",
    target: "workspace",
    unit: "file-in-project",
    executionClass: "lightweight",
    workspaceFiles: ["javascript"],
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: true,
    movableRules: ["react/no-unescaped-entities"],
    pairsByLocation: true,
    fixes: "exact-file",
    replacedByProjectEslint: true,
  },
  reactAccessibility: {
    label: "React accessibility",
    tool: "ESLint",
    engine: "eslint",
    rangeScope: "Selected source files for React analysis.",
    profile: "fast",
    target: "workspace",
    unit: "file-in-project",
    executionClass: "lightweight",
    workspaceFiles: ["javascript"],
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: true,
    pairsByLocation: true,
    replacedByProjectEslint: true,
    setupLabel: "Static JSX accessibility checks",
  },
  vulnerabilities: {
    label: "Vulnerabilities",
    tool: "OSV",
    engine: "osv",
    rangeScope: "Dependency manifests and supported lockfiles.",
    profile: "thorough",
    target: "repository",
    unit: "project",
    executionClass: "network",
    workspaceFiles: ["manifest"],
    observationInputs: "disabled",
    typescriptParser: false,
    messagesQuoteSource: false,
    files: "lockfiles",
    metric: "severity",
  },
} as const satisfies Readonly<Record<CheckId, CheckDefinition>>);

export function checkDefinition(checkId: string): CheckDefinition | undefined {
  return Object.hasOwn(CHECK_DEFINITIONS, checkId)
    ? CHECK_DEFINITIONS[checkId as CheckId]
    : undefined;
}

/** Checks whose definition sets a trait to one of the given values. */
export type CheckIdWith<K extends keyof CheckDefinition, V> = {
  [Id in CheckId]: (typeof CHECK_DEFINITIONS)[Id] extends Readonly<Record<K, V>>
    ? Id
    : never;
}[CheckId];

/** Whether a check can read TypeScript compiler inputs. */
export function usesCompiler(checkId: string): boolean {
  return checkDefinition(checkId)?.compiler !== undefined;
}

export function checksWhere(
  matches: (definition: CheckDefinition) => boolean,
): ReadonlySet<CheckId> {
  return new Set(
    (Object.keys(CHECK_DEFINITIONS) as CheckId[]).filter((id) =>
      matches(CHECK_DEFINITIONS[id]),
    ),
  );
}

/** Each profile runs its own checks plus those of every smaller profile. */
export const PROFILE_CHECKS: Readonly<
  Record<CheckDefinition["profile"], ReadonlySet<CheckId>>
> = Object.freeze({
  fast: checksWhere(({ profile }) => profile === "fast"),
  recommended: checksWhere(({ profile }) => profile !== "thorough"),
  thorough: checksWhere(() => true),
});

/** Checks whose messages may quote source, so are shown only after review. */
export const SOURCE_BEARING_MESSAGES: ReadonlySet<string> = checksWhere(
  ({ messagesQuoteSource }) => messagesQuoteSource,
);
