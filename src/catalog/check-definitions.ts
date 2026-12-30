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
  /** Inputs outside this declaration make observation caching ineligible. */
  readonly observationInputs:
    "snapshot-only" | "installed-dependencies" | "disabled";
  /** Runs ESLint with @typescript-eslint/parser inside an analyzer worker. */
  readonly typescriptParser: boolean;
  /** Analyzer messages can quote project source. */
  readonly messagesQuoteSource: boolean;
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
    observationInputs: "disabled",
    typescriptParser: false,
    messagesQuoteSource: false,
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
    observationInputs: "installed-dependencies",
    typescriptParser: true,
    messagesQuoteSource: true,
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
    observationInputs: "installed-dependencies",
    typescriptParser: false,
    messagesQuoteSource: true,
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
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: false,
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
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: false,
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
    observationInputs: "snapshot-only",
    typescriptParser: false,
    messagesQuoteSource: false,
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
    observationInputs: "disabled",
    typescriptParser: false,
    messagesQuoteSource: false,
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
    observationInputs: "snapshot-only",
    typescriptParser: false,
    messagesQuoteSource: false,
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
    observationInputs: "snapshot-only",
    typescriptParser: false,
    messagesQuoteSource: false,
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
    observationInputs: "installed-dependencies",
    typescriptParser: false,
    messagesQuoteSource: false,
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
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: true,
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
    observationInputs: "snapshot-only",
    typescriptParser: true,
    messagesQuoteSource: true,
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
    observationInputs: "disabled",
    typescriptParser: false,
    messagesQuoteSource: false,
  },
} as const satisfies Readonly<Record<CheckId, CheckDefinition>>);

export function checkDefinition(checkId: string): CheckDefinition | undefined {
  return Object.hasOwn(CHECK_DEFINITIONS, checkId)
    ? CHECK_DEFINITIONS[checkId as CheckId]
    : undefined;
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
