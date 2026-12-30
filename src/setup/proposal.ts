import type { InitHookActivation } from "../hooks/types.js";
import type { RepositoryInspection } from "../project/types.js";
import type { InitFileChange } from "../shared/file-change.js";
import { PROJECT_ESLINT_DISCLOSURE } from "./eslint-setup.js";
import {
  existingFormattingChoice,
  formattingConfigForInit,
} from "./formatting-config.js";
import { proposeConfig } from "./proposed-config.js";
import { defaultHookActivation, proposedHook } from "./proposed-hook.js";
import {
  effectiveInitProfile,
  environments,
  existingCheckEntries,
  priorOnUnavailable,
  recommendedChecks,
  selectChecksForInit,
} from "./recommended-checks.js";
import {
  OSV_NETWORK_DISCLOSURE,
  type CreateInitProposalOptions,
  type InitFormattingChoice,
  type InitNetworkCheck,
  type InitOsvUnavailable,
  type InitProposal,
} from "./types.js";

function initLimitations(
  options: CreateInitProposalOptions,
  hookActivation: InitHookActivation,
  eslintSetup: {
    engine: "managed" | "project";
    conflicts: readonly string[];
  },
): readonly string[] {
  return Object.freeze([
    "Recommendations are based on inspected manifests, source extensions, workspaces, and lockfiles; review the exact proposal before applying it.",
    "Setup writes are reviewed before applying; selecting an installation folder first uses that project’s package manager.",
    "Commit checks and zedbee checks read staged configuration. Stage .zedbeerc.jsonc and other generated setup files before checking or committing.",
    "Generated hooks use the project installation of Zedbee, which must remain installed. Existing hook commands are preserved; disable overlapping Zedbee checks if they are already handled by your hook.",
    ...(hookActivation.status === "pending" &&
    hookActivation.remediation !== undefined
      ? [hookActivation.remediation]
      : []),
    ...(options.formattingImport?.limitations ?? []),
    ...(eslintSetup.engine === "project"
      ? [PROJECT_ESLINT_DISCLOSURE, ...eslintSetup.conflicts]
      : []),
  ]);
}

function initProposalFiles(
  config: InitFileChange,
  options: CreateInitProposalOptions,
): readonly InitFileChange[] {
  return Object.freeze([
    config,
    ...(options.hookChange === undefined ? [] : [options.hookChange]),
    ...(options.hookChanges ?? []),
    ...(options.workflow === "github" && options.workflowChange !== undefined
      ? [options.workflowChange]
      : []),
  ]);
}

function networkChecks(
  vulnerabilitiesEnabled: boolean,
  onUnavailable: InitOsvUnavailable,
): readonly InitNetworkCheck[] {
  return Object.freeze(
    vulnerabilitiesEnabled
      ? [
          Object.freeze({
            id: "vulnerabilities" as const,
            usesNetwork: true,
            onUnavailable,
            disclosure: OSV_NETWORK_DISCLOSURE,
          }),
        ]
      : [],
  );
}

/** Trust the formatting choice needs granted, or no longer needs. */
function prettierTrustFields(
  choice: InitFormattingChoice,
  options: CreateInitProposalOptions,
): Partial<InitProposal> {
  const trustRoots = options.projectPrettierTrustRoots ?? [];
  const revokeRoots = options.projectPrettierRevokeRoots ?? [];
  if (choice === "project" && trustRoots.length > 0)
    return {
      projectPrettierTrustRoots: trustRoots,
      ...(options.projectPrettierTrustConfirmed === true
        ? { projectPrettierTrustConfirmed: true }
        : {}),
    };
  if ((choice === "managed" || choice === "off") && revokeRoots.length > 0)
    return { projectPrettierRevokeRoots: revokeRoots };
  return {};
}

function formattingFields(
  options: CreateInitProposalOptions,
): Partial<InitProposal> & Pick<InitProposal, "formatting"> {
  // Repeat init preserves an existing explicit engine choice unless the user
  // selects a different one, so the preview never misstates current policy.
  const formatting =
    options.formatting ??
    existingFormattingChoice(options.configBefore ?? null);
  return {
    formatting,
    ...(options.formattingScope === undefined
      ? {}
      : {
          formattingScope: options.formattingScope,
          formattingScopeRoots: options.formattingScopeRoots ?? [],
        }),
    ...(options.formattingImport === undefined
      ? {}
      : { formattingImport: options.formattingImport }),
    ...(options.formattingDetection === undefined
      ? {}
      : {
          formattingDetection: Object.freeze(
            options.formattingDetection.map((entry) =>
              Object.freeze({ ...entry }),
            ),
          ),
        }),
    ...prettierTrustFields(formatting, options),
    ...(options.executableEvaluatedConfigs === undefined
      ? {}
      : {
          executableEvaluatedConfigs: Object.freeze([
            ...options.executableEvaluatedConfigs,
          ]),
        }),
  };
}

function workflowFields(
  options: CreateInitProposalOptions,
): Partial<InitProposal> {
  return {
    ...(options.workflow === undefined ? {} : { workflow: options.workflow }),
    ...(options.workflowAvailable === undefined
      ? {}
      : { workflowAvailable: options.workflowAvailable }),
    ...(options.workflowMessage === undefined
      ? {}
      : { workflowMessage: options.workflowMessage }),
  };
}

/** Which checks the proposal turns on, and how they behave offline. */
function checkPlan(
  inspection: RepositoryInspection,
  options: CreateInitProposalOptions,
) {
  const before = options.configBefore ?? null;
  const detectedEnvironments = environments(inspection);
  const existing = existingCheckEntries(before);
  const profile = effectiveInitProfile(before, options.profile);
  const selected = selectChecksForInit(
    options,
    existing,
    recommendedChecks(inspection, detectedEnvironments, profile),
  );
  const vulnerabilityScanningAvailable = inspection.lockfiles.length > 0;
  return {
    detectedEnvironments,
    profile,
    selected,
    vulnerabilityScanningAvailable,
    vulnerabilitiesEnabled:
      vulnerabilityScanningAvailable && selected.includes("vulnerabilities"),
    osvUnavailable:
      options.osvUnavailable ?? priorOnUnavailable(existing) ?? "block",
  };
}

export function createInitProposal(
  inspection: RepositoryInspection,
  options: CreateInitProposalOptions,
): InitProposal {
  const plan = checkPlan(inspection, options);
  const { eslint, ...config } = proposeConfig(inspection, options, {
    profile: plan.profile,
    profileExplicit: options.profile !== undefined,
    checks: options.checks,
    changedChecks: options.changedChecks,
    vulnerabilitiesEnabled: plan.vulnerabilitiesEnabled,
    osvUnavailable: plan.osvUnavailable,
    formatting: formattingConfigForInit(options),
    schemaReference: options.schemaReference,
  });
  const hook = proposedHook(options.hook);
  const hookActivation = options.hookActivation ?? defaultHookActivation(hook);
  return Object.freeze({
    repositoryRoot: options.repositoryRoot,
    ...workflowFields(options),
    profile: plan.profile,
    hook,
    hookActivation,
    ...(options.hooksPathChange === undefined
      ? {}
      : { hooksPathChange: options.hooksPathChange }),
    detectedEnvironments: plan.detectedEnvironments,
    recommendedChecks: plan.selected,
    vulnerabilityScanningAvailable: plan.vulnerabilityScanningAvailable,
    osvUnavailable: plan.osvUnavailable,
    networkChecks: networkChecks(
      plan.vulnerabilitiesEnabled,
      plan.osvUnavailable,
    ),
    limitations: initLimitations(options, hookActivation, eslint),
    diagnosticMessages: config.diagnosticMessages,
    eslintEngine: eslint.engine,
    eslintConflicts: eslint.conflicts,
    projectEslintMessages: eslint.messages,
    projectEslintTrustRoots: eslint.roots,
    ...(options.projectEslintTrustConfirmed === true
      ? { projectEslintTrustConfirmed: true }
      : {}),
    ...(options.projectEslintMessagesConfirmed === true
      ? { projectEslintMessagesConfirmed: true }
      : {}),
    ...formattingFields(options),
    files: initProposalFiles(config.change, options),
  });
}
