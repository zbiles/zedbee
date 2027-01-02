import { defined } from "../../../shared/defined.js";
import type { ProjectPrettierInstallation } from "../../../core/checks/contract/project-prettier.js";
import {
  type ProjectPrettierPermit,
  requireProjectPrettierTrust,
} from "../data/project-trust.js";
import { CheckIncompleteError } from "../../../core/checks/failures/incomplete-error.js";
import { SYNTAX_ERROR_REMEDIATION } from "../contract/syntax-error.js";
import {
  attributeFormatting,
  comparisonIncomplete,
} from "./formatting-findings.js";
import { canonicalPath } from "../../../core/platform/canonical-path.js";
import type {
  CheckResult,
  Finding,
  FormattingProvenance,
} from "../../../core/findings/types.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { CheckRunContext } from "../../../core/checks/contract/adapter.js";
import { incompleteResult } from "../../../core/checks/results/incomplete-result.js";
import {
  sourceForFile,
  ProjectFormattingSourceLimitError,
} from "../data/formatting-source.js";
import {
  owningProjectRoot,
  openProjectFormatter,
} from "../data/project-engine.js";
import type { ProjectFormatterSession } from "../data/project-session.js";
import { ProjectPrettierFailureError } from "../contract/project-error.js";
import { resolveProjectPrettierInstallation } from "../data/project-installation.js";

function projectFailureResult(
  error: ProjectPrettierFailureError,
  remediation: string,
): CheckResult {
  return incompleteResult({
    checkId: "formatting",
    durationMs: 0,
    code: error.code,
    message: error.message,
    ...defined({ path: error.failure.file }),
    remediation,
  });
}

/** What checking project-formatted files adds to the overall result. */
interface ProjectFormattingOutcome {
  readonly findings: Finding[];
  readonly provenance: FormattingProvenance[];
  readonly ignored: { file: string; reason: string }[];
  readonly checked: Set<string>;
}

interface ProjectFormattingRun {
  readonly context: CheckRunContext;
  readonly unsupportedByPath: ReadonlyMap<string, UnsupportedEntry>;
  readonly outcome: ProjectFormattingOutcome;
}

type UnsupportedEntry =
  CheckRunContext["snapshots"]["unsupportedEntries"][number];

const UNSUPPORTED_CODES: Readonly<Record<string, string>> = {
  binary: "UNSUPPORTED_BINARY_INPUT",
  "git-lfs-pointer": "GIT_LFS_POINTER",
};

function unsupportedContents({ kind, path }: UnsupportedEntry): CheckResult {
  return incompleteResult({
    checkId: "formatting",
    durationMs: 0,
    code: UNSUPPORTED_CODES[kind] ?? "GIT_SUBMODULE_UNAVAILABLE",
    message:
      "The selected project formatter supports this path, but its contents are not available as text.",
    path,
    remediation:
      "Provide valid text in the selected revision, or explicitly exclude the path from formatting if it is not intended to be formatted.",
  });
}

function formattingFailure(error: unknown): CheckResult {
  if (error instanceof ProjectPrettierFailureError) {
    return projectFailureResult(
      error,
      error.failure.syntaxErrorLine === undefined
        ? "Fix the project Prettier configuration or plugin, then retry."
        : SYNTAX_ERROR_REMEDIATION,
    );
  }
  if (error instanceof CheckIncompleteError) return comparisonIncomplete(error);
  if (error instanceof ProjectFormattingSourceLimitError) {
    return incompleteResult({
      checkId: "formatting",
      durationMs: 0,
      code: "PROJECT_PRETTIER_OUTPUT_LIMIT",
      message: `${error.file} is too large for project formatting.`,
      path: error.file,
      remediation:
        "Exclude this file from formatting or reduce it below the project formatting size limit.",
    });
  }
  return incompleteResult({
    checkId: "formatting",
    durationMs: 0,
    code: "PRETTIER_FAILED",
    message: "The project's Prettier could not format a changed file.",
    remediation:
      "Fix the project Prettier configuration or plugin, then retry.",
  });
}

/** Files by the project whose Prettier formats them. */
function groupByProject(
  context: CheckRunContext,
  files: readonly string[],
): ReadonlyMap<string, readonly string[]> {
  const grouped = new Map<string, string[]>();
  for (const file of files) {
    const projectRoot = owningProjectRoot(
      context.targetInspection.workspaces,
      file,
    );
    const group = grouped.get(projectRoot) ?? [];
    group.push(file);
    grouped.set(projectRoot, group);
  }
  return grouped;
}

interface OpenProject {
  readonly installation: ProjectPrettierInstallation;
  readonly session: ProjectFormatterSession;
}

/** Runs one step, turning a structured formatter failure into a result. */
async function orFailureResult<T>(
  step: () => Promise<T>,
  remediation: string,
): Promise<{ readonly value: T } | { readonly failure: CheckResult }> {
  try {
    return { value: await step() };
  } catch (error) {
    if (error instanceof ProjectPrettierFailureError)
      return { failure: projectFailureResult(error, remediation) };
    throw error;
  }
}

/** Checks consent, finds the installed Prettier and starts its worker. */
async function openProject(
  context: CheckRunContext,
  projectRoot: string,
): Promise<OpenProject | CheckResult> {
  const { repositoryRoot, signal } = context;
  const snapshotRoot = context.snapshots.targetDir;
  // Invocation-only consent comes only from the trusted parent CLI flag;
  // tracked configuration can never supply executable-code permission.
  let permit: ProjectPrettierPermit;
  try {
    permit = await requireProjectPrettierTrust(
      repositoryRoot,
      projectRoot,
      context.projectPrettierTrust === true,
    );
  } catch {
    return incompleteResult({
      checkId: "formatting",
      durationMs: 0,
      code: "PROJECT_PRETTIER_TRUST_REQUIRED",
      message:
        projectRoot === "."
          ? "Using this project's Prettier requires explicit trust for this repository."
          : `Using Prettier for ${projectRoot} requires explicit trust. Each package in the repository needs its own.`,
      remediation:
        "Run zedbee init with project formatting, or pass --trust prettier for this invocation.",
    });
  }
  const installed = await orFailureResult(
    () =>
      resolveProjectPrettierInstallation(
        repositoryRoot,
        projectRoot,
        snapshotRoot,
      ),
    "Install a supported Prettier version in the project, then retry.",
  );
  if ("failure" in installed) return installed.failure;
  const installation = installed.value;
  const opened = await orFailureResult(
    async () =>
      openProjectFormatter({
        checkoutRoot: await canonicalPath(repositoryRoot),
        snapshotRoot,
        projectRoot,
        installation,
        permit,
        signal,
      }),
    "Review the project Prettier installation and configuration, then retry.",
  );
  if ("failure" in opened) return opened.failure;
  return { installation, session: opened.value };
}

/** Formats one project's files, stopping at the first incomplete one. */
async function formatProjectFiles(
  { context, unsupportedByPath, outcome }: ProjectFormattingRun,
  session: ProjectFormatterSession,
  files: readonly string[],
): Promise<{ readonly configFiles: ReadonlySet<string> } | CheckResult> {
  const configFiles = new Set<string>();
  for (const file of files) {
    if (context.signal.aborted) throw new Error("Formatting check aborted");
    const policy = context.policyForFile("formatting", file, "target");
    if (policy.severity === "off") continue;
    const support = await session.classify(file);
    if (support.kind === "ignored") {
      outcome.ignored.push({ file, reason: support.reason });
      continue;
    }
    const unsupported = unsupportedByPath.get(file);
    if (unsupported !== undefined) return unsupportedContents(unsupported);
    if (support.configFile !== undefined) configFiles.add(support.configFile);
    const source = await sourceForFile(
      context.snapshots.targetDir,
      file,
      LIMITS.projectPrettier.sourceBytes,
    );
    if (source === undefined) continue;
    const result = await session.format(file, source);
    if (result.kind === "ignored") {
      // Ignored and unsupported files stay distinguishable from files that
      // were actually formatted and passed.
      outcome.ignored.push({ file, reason: result.reason });
      continue;
    }
    outcome.checked.add(file);
    outcome.findings.push(
      ...(await attributeFormatting(context, {
        file,
        source,
        formatted: result.text,
        engine: "project",
        format: async (text) => {
          const previous = await session.format(file, text);
          return previous.kind === "formatted" ? previous.text : undefined;
        },
      })),
    );
  }
  return { configFiles };
}

async function checkProject(
  run: ProjectFormattingRun,
  projectRoot: string,
  files: readonly string[],
): Promise<CheckResult | undefined> {
  const { context, outcome } = run;
  const project = await openProject(context, projectRoot);
  if ("status" in project) return project;
  const { installation, session } = project;
  let formatted: Awaited<ReturnType<typeof formatProjectFiles>>;
  try {
    formatted = await formatProjectFiles(run, session, files);
  } catch (error) {
    if (context.signal.aborted) throw error;
    formatted = formattingFailure(error);
  } finally {
    await session.close();
  }
  if ("status" in formatted) return formatted;
  outcome.provenance.push(
    Object.freeze({
      engine: "project",
      version: installation.version,
      projectRoot,
      configFiles: Object.freeze(
        [...formatted.configFiles].sort(compareCodeUnits),
      ),
    }),
  );
  return undefined;
}

/** Checks each project's files with its own Prettier. Returns a result only
 * when a project could not be checked completely. */
export async function checkProjectFiles(
  context: CheckRunContext,
  files: readonly string[],
  outcome: ProjectFormattingOutcome,
): Promise<CheckResult | undefined> {
  const run: ProjectFormattingRun = {
    context,
    outcome,
    unsupportedByPath: new Map(
      context.snapshots.unsupportedEntries.map((entry) => [entry.path, entry]),
    ),
  };
  for (const [projectRoot, projectFiles] of groupByProject(context, files)) {
    const incomplete = await checkProject(run, projectRoot, projectFiles);
    if (incomplete !== undefined) return incomplete;
  }
  outcome.provenance.sort((left, right) =>
    compareCodeUnits(left.projectRoot, right.projectRoot),
  );
  return undefined;
}
