import type { FilePolicyResolver } from "../../core/configuration/file-policy.js";
import { runAnalyzerJob } from "../runner/run-job.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import type {
  CheckRunContext,
  CheckExecutionResult,
} from "../contract/adapter.js";
import type { FormattingSettings } from "../../core/configuration/checks/formatting.js";
import { prettierParserFor } from "./supported-path.js";
import type {
  FormattingFixSelection,
  ProjectPrettierInstallation,
} from "./project-types.js";
import { owningProjectRoot } from "./project-engine.js";
import { snapshotIdentity } from "./project-snapshot-identity.js";
import { resolveProjectPrettierInstallation } from "./project-installation.js";
import { compareCodeUnits } from "../../shared/compare.js";
import type { Finding } from "../../core/findings/types.js";
import {
  sanitizeFixCandidates,
  sanitizeFixCandidatesOfKind,
} from "../results/sanitize-fix-candidates.js";
import type {
  FormatFileFixCandidate,
  CheckFixCandidate,
} from "../results/fix-candidate.js";
import type { FixableCheckId } from "../../core/catalog/fixable-checks.js";

function isFixableFormattingFinding(finding: Finding): finding is Finding & {
  readonly severity: "warning" | "error";
  readonly location: NonNullable<Finding["location"]>;
} {
  return (
    finding.check === "formatting" &&
    finding.location !== undefined &&
    (finding.severity === "warning" || finding.severity === "error")
  );
}

async function cachedInstallation(
  installations: Map<string, ProjectPrettierInstallation>,
  context: CheckRunContext,
  projectRoot: string,
): Promise<ProjectPrettierInstallation> {
  const cached = installations.get(projectRoot);
  if (cached !== undefined) return cached;
  const installation = await resolveProjectPrettierInstallation(
    context.repositoryRoot,
    projectRoot,
    context.snapshots.targetDir,
  );
  installations.set(projectRoot, installation);
  return installation;
}

/** Files and their findings, each in a stable order. */
function fixableFindingsByFile(
  findings: readonly Finding[],
): readonly (readonly [string, readonly Finding[]])[] {
  const byFile = new Map<string, Finding[]>();
  for (const finding of findings) {
    if (!isFixableFormattingFinding(finding)) continue;
    const file = normalizeRepositoryRelativePath(finding.location.file);
    const found = byFile.get(file);
    if (found === undefined) byFile.set(file, [finding]);
    else found.push(finding);
  }
  return [...byFile]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([file, found]) => [
      file,
      found.sort((left, right) => compareCodeUnits(left.id, right.id)),
    ]);
}

/** Resolves each project's formatter, and the snapshot's identity, only once. */
class FixEngineSelector {
  private readonly installations = new Map<
    string,
    ProjectPrettierInstallation
  >();
  private identity: string | undefined;

  constructor(private readonly context: CheckRunContext) {}

  async project(file: string): Promise<FormattingFixSelection> {
    const projectRoot = owningProjectRoot(
      this.context.targetInspection.workspaces,
      file,
    );
    const installation = await cachedInstallation(
      this.installations,
      this.context,
      projectRoot,
    );
    this.identity ??= await snapshotIdentity(this.context.snapshots.targetDir);
    return {
      engine: "project",
      projectRoot,
      installationIdentity: installation.identity,
      snapshotIdentity: this.identity,
    };
  }
}

/**
 * Plans whole-working-file formatting for the reported target findings only.
 * The candidate deliberately contains settings or a project engine reference
 * instead of a source snapshot: applying it later formats the then-current
 * working file.
 */
export async function planPrettierFixes(
  context: CheckRunContext,
  findings: readonly Finding[],
): Promise<readonly FormatFileFixCandidate[]> {
  const engines = new FixEngineSelector(context);
  const candidates: FormatFileFixCandidate[] = [];
  for (const [file, fileFindings] of fixableFindingsByFile(findings)) {
    const policy = context.policyForFile("formatting", file, "target");
    if (policy.severity === "off") continue;
    if (policy.engine !== "project" && prettierParserFor(file) === undefined)
      continue;
    candidates.push({
      kind: "format-file",
      checkId: "formatting",
      file,
      findingIds: fileFindings.map((finding) => finding.id),
      severities: fileFindings.map((finding) =>
        finding.severity === "error" ? "error" : "warning",
      ),
      settings: policy.settings,
      selection:
        policy.engine === "project"
          ? await engines.project(file)
          : { engine: "managed", settings: policy.settings },
    });
  }
  return sanitizeFixCandidatesOfKind(
    "format-file",
    candidates,
    {
      checkId: "formatting",
      findingIds: candidates.flatMap((candidate) => candidate.findingIds),
    },
    "Expected a Prettier format-file fix candidate",
  );
}

export async function formatWorkingSource(
  input: {
    readonly file: string;
    readonly source: string;
    readonly settings: Readonly<FormattingSettings>;
  },
  options: { readonly signal?: AbortSignal } = {},
): Promise<string> {
  const file = normalizeRepositoryRelativePath(input.file);
  const parser = prettierParserFor(file);
  if (parser === undefined) {
    throw new TypeError("Expected a supported Prettier file path");
  }
  return runAnalyzerJob(
    {
      version: 1,
      checkId: "formatting",
      operation: "format-working-source",
      input: { ...input, file },
    },
    options,
  );
}

function resolvePolicyForFile(
  executions: readonly CheckExecutionResult[],
): FilePolicyResolver | undefined {
  return executions.find((execution) => execution.policyForFile !== undefined)
    ?.policyForFile;
}

export function addFormattingForExactCandidates(
  candidates: readonly CheckFixCandidate[],
  selected: ReadonlySet<FixableCheckId>,
  executions: readonly CheckExecutionResult[],
): readonly CheckFixCandidate[] {
  if (!selected.has("formatting")) return candidates;
  const policyForFile = resolvePolicyForFile(executions);
  if (policyForFile === undefined) return candidates;

  const byFile = new Map<string, FormatFileFixCandidate>();
  for (const candidate of candidates) {
    if (candidate.kind !== "format-file") continue;
    byFile.set(candidate.file, candidate);
  }
  for (const candidate of candidates) {
    if (
      candidate.kind !== "exact-file" ||
      prettierParserFor(candidate.file) === undefined
    ) {
      continue;
    }
    const policy = policyForFile("formatting", candidate.file, "target");
    if (policy.severity === "off") continue;
    // Project-engine files are formatted by their own engine through the
    // formatting finding path, never by bundling managed settings here.
    if (policy.engine === "project") continue;
    const existing = byFile.get(candidate.file);
    const findingIds = [
      ...(existing?.findingIds ?? []),
      ...candidate.edits.map((edit) => edit.findingId),
    ];
    const severities = [
      ...(existing?.severities ?? []),
      ...candidate.edits.map((edit) => edit.severity),
    ];
    const [formatCandidate] = sanitizeFixCandidates(
      [
        {
          kind: "format-file",
          checkId: "formatting",
          file: candidate.file,
          findingIds,
          severities,
          settings: policy.settings,
        },
      ],
      { checkId: "formatting", findingIds },
    );
    byFile.set(candidate.file, formatCandidate as FormatFileFixCandidate);
  }
  const otherCandidates = candidates.filter(
    (candidate) => candidate.kind !== "format-file",
  );
  const formattingCandidates = [...byFile.values()];
  return Object.freeze([...otherCandidates, ...formattingCandidates]);
}
