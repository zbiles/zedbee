import { defined } from "../../../shared/defined.js";
import { upgradeConfigSource } from "../../../core/configuration/upgrade-config.js";
import { parse } from "jsonc-parser";
import { isDeepStrictEqual } from "node:util";
import {
  ProjectEslintSetupError,
  PROJECT_ESLINT_DISCLOSURE,
} from "./eslint-setup.js";
import {
  ImportCaptureError,
  ProjectWorkspaceLayoutError,
  ProjectPrettierFailureError,
} from "../../formatting/index.js";
import { ExecutableImportStaleError } from "../data/prettier/import-provenance.js";
import { ProjectPrettierTrustRequiredError } from "./prettier/formatter-setup.js";
import { knownFailureReason } from "./failure-reason.js";
import { HookInstallationError } from "../../hooks/index.js";
import { metadataSizeFailure } from "../../../core/files/metadata-limit.js";
import { RepositoryInspectionError } from "../../../core/files/inspection-error.js";
import { GithubWorkflowSetupError } from "../data/github-workflow.js";
import { SettingsCopyError } from "../contract/refusal.js";
import { InitRollbackError } from "./init-transaction.js";
import { sanitizeSourceLine } from "../../../shared/source-line.js";
import { CONFIG_FILENAME } from "../../../core/configuration/selection-path.js";
import type { InitProposal } from "../contract/types.js";

export function publicProposal(proposal: InitProposal) {
  return {
    profile: proposal.profile,
    diagnosticMessages: proposal.diagnosticMessages ?? "contextual",
    workflow: proposal.workflow ?? "none",
    workflowAvailable: proposal.workflowAvailable ?? false,
    ...defined({ workflowMessage: proposal.workflowMessage }),
    hook: proposal.hook,
    hookActivation: proposal.hookActivation,
    ...defined({ hooksPathChange: proposal.hooksPathChange }),
    detectedEnvironments: proposal.detectedEnvironments,
    recommendedChecks: proposal.recommendedChecks,
    eslintEngine: proposal.eslintEngine ?? "managed",
    eslintConflicts: proposal.eslintConflicts ?? [],
    projectEslintMessages: proposal.projectEslintMessages ?? "redacted",
    projectEslintTrustRoots: proposal.projectEslintTrustRoots ?? [],
    projectEslintTrustConfirmed: proposal.projectEslintTrustConfirmed === true,
    projectEslintMessagesConfirmed:
      proposal.projectEslintMessagesConfirmed === true,
    formatting: proposal.formatting ?? "managed",
    formattingScope: proposal.formattingScope ?? "repository",
    formattingScopeRoots: proposal.formattingScopeRoots ?? [],
    ...defined({ formattingDetection: proposal.formattingDetection }),
    ...(proposal.formattingImport === undefined
      ? {}
      : {
          formattingImport: {
            settings: proposal.formattingImport.settings,
            overrides: proposal.formattingImport.overrides,
            limitations: proposal.formattingImport.limitations,
          },
        }),
    vulnerabilityScanningAvailable: proposal.vulnerabilityScanningAvailable,
    osvUnavailable: proposal.osvUnavailable,
    networkChecks: proposal.networkChecks,
    limitations: proposal.limitations,
    files: proposal.files.map(
      ({ relativePath, beforeHash, afterHash, diff, mode }) => ({
        relativePath,
        beforeHash,
        afterHash,
        diff,
        mode,
      }),
    ),
  };
}

function configChangeMessage(
  proposal: InitProposal,
  applied: boolean,
): string | undefined {
  const config = proposal.files.find(
    ({ relativePath }) => relativePath === CONFIG_FILENAME,
  );
  if (config === undefined || config.before === config.after) return undefined;
  function generated(source: string | null): unknown {
    const parsed =
      source === null ? undefined : parse(upgradeConfigSource(source));
    const isManagedFormatting = (entry: { generated?: string } | null) =>
      ["prettier-copy", "prettier-engine", "prettier-scope"].includes(
        entry?.generated ?? "",
      );
    return {
      overrides: Array.isArray(parsed?.overrides)
        ? parsed.overrides.filter(isManagedFormatting)
        : [],
      exclusions: Array.isArray(parsed?.exclusions)
        ? parsed.exclusions.filter(isManagedFormatting)
        : [],
      settings: isManagedFormatting(parsed?.checks?.formatting)
        ? parsed.checks.formatting
        : undefined,
    };
  }
  if (config.before === null)
    return applied
      ? "Created .zedbeerc.jsonc."
      : "Will create .zedbeerc.jsonc.";
  const verb = applied ? "Updated" : "Will update";
  return isDeepStrictEqual(generated(config.before), generated(config.after))
    ? `${verb} .zedbeerc.jsonc.`
    : `${verb} generated formatting settings in .zedbeerc.jsonc.`;
}

function eslintLines(proposal: InitProposal): string[] {
  if (proposal.eslintEngine !== "project") return [];
  return [
    PROJECT_ESLINT_DISCLOSURE,
    `Project diagnostic messages: ${proposal.projectEslintMessages ?? "redacted"}`,
    ...(proposal.eslintConflicts ?? []).map(
      (value) => `Configuration conflict: ${sanitizeSourceLine(value)}`,
    ),
  ];
}

function formattingLines(proposal: InitProposal): string[] {
  const detection = proposal.formattingDetection ?? [];
  if (detection.length === 0) {
    if (proposal.formattingDetection === undefined) return [];
    return [
      "Prettier setup: none detected; Zedbee keeps its managed formatter.",
    ];
  }
  return detection.map(
    (entry) =>
      `Prettier setup: ${
        entry.projectRoot === "."
          ? "repository root"
          : sanitizeSourceLine(entry.projectRoot)
      } — ${entry.status}${
        entry.version === undefined
          ? ""
          : ` (Prettier ${sanitizeSourceLine(entry.version)})`
      }${entry.executableConfig ? "; executable configuration" : ""}`,
  );
}

export function renderText(proposal: InitProposal, applied: boolean): string {
  const lines = [
    applied
      ? "Zedbee initialization applied."
      : "Zedbee initialization preview.",
    `Profile: ${proposal.profile}`,
    `Hook: ${proposal.hook}`,
    `GitHub workflow: ${proposal.workflow === "github" ? "requested" : "not requested"}`,
    ...(proposal.workflowMessage === undefined
      ? []
      : [proposal.workflowMessage]),
    `Hook activation: ${proposal.hookActivation.status} — ${proposal.hookActivation.message}`,
    `Detected: ${proposal.detectedEnvironments.join(", ") || "none"}`,
    `Recommended checks: ${proposal.recommendedChecks.join(", ") || "none"}`,
    `ESLint: ${proposal.eslintEngine === "project" ? "project (experimental)" : "built-in (default)"}`,
    ...eslintLines(proposal),
    `Managed diagnostic messages: ${proposal.diagnosticMessages ?? "contextual"}. Contextual local reports include source names with targeted redaction. For managed source-free messages, use --messages source-free (also omits source excerpts). Project ESLint message permissions are separate.`,
    `Formatting: ${proposal.formatting ?? "managed"}`,
    `Formatting scope: ${proposal.formattingScope === "projects" ? proposal.formattingScopeRoots?.map(sanitizeSourceLine).join(", ") || "repository" : "whole repository"}`,
    ...formattingLines(proposal),
    ...(proposal.vulnerabilityScanningAvailable
      ? [`OSV unavailable: ${proposal.osvUnavailable}`]
      : []),
  ];
  for (const network of proposal.networkChecks) {
    lines.push(`Network: ${network.disclosure}`);
  }
  if (proposal.hookActivation.remediation !== undefined) {
    lines.push(
      `${proposal.hookActivation.status === "active" ? "Files to stage" : "Hook activation required"}: ${proposal.hookActivation.remediation}`,
    );
  }
  if (proposal.hookActivation.staging !== undefined) {
    lines.push(`Files to stage: ${proposal.hookActivation.staging}`);
  }
  const configUpdate = configChangeMessage(proposal, applied);
  if (configUpdate !== undefined) lines.push(configUpdate);
  for (const file of proposal.files)
    if (file.before !== file.after) lines.push("", file.diff);
  if (proposal.hooksPathChange !== undefined)
    lines.push(
      `Git configuration: core.hooksPath → ${proposal.hooksPathChange.after}`,
    );
  if (applied)
    lines.push(
      "",
      "Stage .zedbeerc.jsonc and the other setup files before checking or committing; commit checks use staged configuration.",
    );
  if (!applied) lines.push("", "No files were written without confirmation.");
  return `${lines.join("\n")}\n`;
}

export function renderInitFailure(error: unknown): string {
  const lines = ["Zedbee could not initialize this repository safely."];
  const metadataLimit = metadataSizeFailure(error);
  if (metadataLimit !== undefined) {
    lines.push(
      `Reason: ${metadataLimit.message}`,
      ...(metadataLimit.path === undefined
        ? []
        : [`File: ${metadataLimit.path}`]),
      `Remediation: ${metadataLimit.remediation}`,
    );
  } else if (
    error instanceof ImportCaptureError ||
    error instanceof ProjectWorkspaceLayoutError
  ) {
    lines.push(
      "Reason: One-time Prettier import is unavailable for these configuration inputs or installed dependency layout.",
      "Remediation: Use managed formatting settings or project formatting, or reduce the captured inputs and retry.",
    );
  } else if (error instanceof InitRollbackError) {
    lines.push(`Reason: ${error.message}`);
  } else if (error instanceof ExecutableImportStaleError) {
    lines.push(`Reason: ${error.message}`);
  } else if (
    error instanceof ProjectPrettierFailureError &&
    error.code === "PROJECT_PRETTIER_CONFIG_INVALID"
  ) {
    lines.push(
      "Reason: The project configuration could not be evaluated from captured inputs; one-time import is unavailable.",
      "Remediation: Check relative shared configuration paths and installed dependencies, then retry.",
    );
  } else if (error instanceof ProjectEslintSetupError) {
    lines.push(`Reason: ${error.message}`);
  } else if (error instanceof GithubWorkflowSetupError) {
    lines.push(`Reason: ${error.message}`);
  } else if (error instanceof HookInstallationError) {
    // Some of these list commands on lines of their own.
    lines.push(error.message);
  } else if (
    error instanceof RepositoryInspectionError &&
    error.code === "UNSAFE_SNAPSHOT_PATH"
  ) {
    lines.push(
      "Reason: Repository inspection found a symbolic link that leaves the repository.",
      "Remediation: Remove the external link or move it into a directory Zedbee ignores.",
    );
  } else if (error instanceof ProjectPrettierTrustRequiredError) {
    lines.push(`Reason: ${error.message}`);
    lines.push(
      "Remediation: Re-run zedbee init with --trust prettier, or run interactively to review the execution disclosure.",
    );
  } else if (error instanceof SettingsCopyError) {
    lines.push(`Reason: ${error.message}`);
    lines.push(
      ...[...new Set(error.limitations)].map(
        (line) => `- ${sanitizeSourceLine(line)}`,
      ),
    );
    lines.push(
      "Remediation: Run zedbee init interactively to review and accept the settings-copy limitations.",
    );
  } else {
    const reason = knownFailureReason(error);
    lines.push(
      reason === undefined
        ? "Run zedbee doctor to check this repository."
        : `Reason: ${reason}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function renderInteractiveResult(
  confirmed: boolean,
  proposal: InitProposal,
): string {
  if (!confirmed) return "Zedbee initialization cancelled\n";
  const configUpdate = configChangeMessage(proposal, true);
  const lines = [
    "Zedbee initialized successfully",
    ...(configUpdate === undefined ? [] : [configUpdate]),
    "Stage .zedbeerc.jsonc and the other setup files before checking or committing; commit checks use staged configuration.",
  ];
  if (proposal.hook === "husky") {
    lines.push(`Hook activation: ${proposal.hookActivation.message}`);
  }
  if (proposal.hookActivation.remediation !== undefined) {
    lines.push(`Next step: ${proposal.hookActivation.remediation}`);
  }
  if (proposal.hookActivation.staging !== undefined) {
    lines.push(`Files to stage: ${proposal.hookActivation.staging}`);
  }
  return `${lines.join("\n")}\n`;
}
