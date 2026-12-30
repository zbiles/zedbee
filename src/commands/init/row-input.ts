import type { Key } from "ink";
import {
  CHECK_IDS,
  PROFILE_IDS,
  type CheckId,
} from "../../configuration/schema.js";
import type { InitInputContext } from "./input.js";
import {
  FORMATTING_CHOICES,
  SECONDARY_FORMATTING_CHOICES,
  formattingFocusIndex,
  hasFormattingScope,
  hookFocusCount,
  reviewFocusIndex,
  telemetryFocusIndex,
  workflowFocusIndex,
} from "./view.js";

function toggleHook({ form }: InitInputContext): void {
  if (form.hookSelection === "none") {
    form.setHookSelection(form.lastHookSelection);
  } else {
    form.setLastHookSelection(form.hookSelection);
    form.setHookSelection("none");
  }
}

/** Switch between a repository-owned hook and the ordinary local one. */
function toggleHookOwner({ proposal, form }: InitInputContext): void {
  const { hookSelection } = form;
  const ordinary = proposal.hookChoices!.includes("husky") ? "husky" : "raw";
  const next =
    hookSelection === "tracked" || hookSelection === "repository"
      ? ordinary
      : form.lastRepositorySelection;
  if (hookSelection === "tracked" || hookSelection === "repository")
    form.setLastRepositorySelection(hookSelection);
  form.setLastHookSelection(next);
  form.setHookSelection(next);
}

function toggleRepositoryHook({ form }: InitInputContext): void {
  const next = form.hookSelection === "tracked" ? "repository" : "tracked";
  form.setLastRepositorySelection(next);
  form.setLastHookSelection(next);
  form.setHookSelection(next);
}

/** Move to a neighbouring profile and reset the checks to its defaults. */
function changeProfile(
  offset: 1 | -1,
  { form, proposalForSelection }: InitInputContext,
): void {
  const currentIndex = PROFILE_IDS.indexOf(form.baseProfile);
  const nextProfile =
    PROFILE_IDS[
      (currentIndex + offset + PROFILE_IDS.length) % PROFILE_IDS.length
    ]!;
  const nextProposal = proposalForSelection({
    profile: nextProfile,
    profileExplicit: true,
    eslintEngine: form.eslintEngine,
    eslintTrust: form.eslintTrust,
    eslintMessages: form.eslintMessages,
    eslintMessageTrust: form.eslintMessageTrust,
    osvUnavailable: form.osvUnavailable,
    hook: form.hookSelection,
    formatting: form.formatting,
    projectTrust: form.projectTrust,
    evaluatedImport: form.evaluatedImport,
    scope: form.scope,
    workflow: form.workflow,
  });
  form.setBaseProfile(nextProfile);
  form.setProfileSelected(true);
  form.setCustomized(false);
  form.setSelected(new Set(nextProposal.recommendedChecks));
}

function changeFormatting(
  offset: 1 | -1,
  { proposal, form }: InitInputContext,
): void {
  const formattingDetected = (proposal.formattingDetection?.length ?? 0) > 0;
  form.setFormatting((current) => {
    const visible = formattingDetected
      ? FORMATTING_CHOICES
      : SECONDARY_FORMATTING_CHOICES;
    const base = current ?? proposal.formatting ?? "managed";
    const index = visible.indexOf(base);
    return visible[(index + offset + visible.length) % visible.length]!;
  });
}

function toggleCheck(
  check: CheckId,
  { form, choices }: InitInputContext,
): void {
  if (
    choices.effectiveEslintEngine === "project" &&
    ["reactCorrectness", "reactAccessibility"].includes(check)
  )
    return;
  form.setSelected((current) => {
    const next = new Set(current);
    if (next.has(check)) next.delete(check);
    else next.add(check);
    return next;
  });
  form.setCustomized(true);
}

/** Space on a check, a vulnerability-outage choice or the review button. */
function activateRow(context: InitInputContext): void {
  const { proposal, reviewedProposal, form, choices, beginReview } = context;
  const { focus } = form;
  const hookRows = hookFocusCount(reviewedProposal);
  if (
    proposal.vulnerabilityScanningAvailable &&
    focus === CHECK_IDS.length + 1 + hookRows
  ) {
    form.setOsvUnavailable("block");
    return;
  }
  if (
    proposal.vulnerabilityScanningAvailable &&
    focus === CHECK_IDS.length + 2 + hookRows
  ) {
    form.setOsvUnavailable("warn");
    return;
  }
  if (focus === reviewFocusIndex(reviewedProposal)) {
    if (!choices.projectTrustRequired) beginReview();
    return;
  }
  const check = CHECK_IDS[focus - 1 - hookRows];
  if (check !== undefined) toggleCheck(check, context);
}

/**
 * Rows that space and both arrows change. Returns whether the focused row is
 * one of them, even when its value is currently fixed.
 */
function adjustRow(key: Key, context: InitInputContext): boolean {
  const { proposal, reviewedProposal, form } = context;
  const { focus } = form;
  const hookRows = hookFocusCount(reviewedProposal);
  const formattingRow = formattingFocusIndex(reviewedProposal);
  if (hookRows > 0 && focus === 1) {
    toggleHook(context);
  } else if (hookRows >= 2 && focus === 2) {
    toggleHookOwner(context);
  } else if (hookRows === 3 && focus === 3) {
    toggleRepositoryHook(context);
  } else if (focus === formattingRow) {
    changeFormatting(key.leftArrow ? -1 : 1, context);
  } else if (
    hasFormattingScope(reviewedProposal) &&
    focus === formattingRow + 1
  ) {
    form.setScope((value) =>
      value === "projects" ? "repository" : "projects",
    );
  } else if (
    reviewedProposal.workflowAvailable === true &&
    focus === workflowFocusIndex(reviewedProposal)
  ) {
    form.setWorkflow((value) => (value === "github" ? "none" : "github"));
  } else if (focus === telemetryFocusIndex(reviewedProposal)) {
    if (!proposal.telemetryDisabledByEnvironment)
      form.setTelemetryEnabled((value) => !value);
  } else return false;
  return true;
}

/** Apply space or a horizontal arrow to the focused setup row. */
export function handleSetupRow(
  input: string,
  key: Key,
  context: InitInputContext,
): void {
  const horizontal = key.leftArrow || key.rightArrow;
  if (input !== " " && !horizontal) return;
  if (context.form.focus === 0 && horizontal) {
    changeProfile(key.rightArrow ? 1 : -1, context);
    return;
  }
  if (adjustRow(key, context)) return;
  if (input === " ") activateRow(context);
}
