import type { Key } from "ink";
import { PROFILE_IDS } from "../../../core/configuration/profile-ids.js";
import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import {
  firstCheckFocusIndex,
  formattingFocusIndex,
  formattingScopeFocusIndex,
  hasFormattingScope,
  HOOK_OWNER_FOCUS_INDEX,
  hookFocusCount,
  INSTALL_HOOK_FOCUS_INDEX,
  outageFocusIndex,
  PROFILE_FOCUS_INDEX,
  reviewFocusIndex,
  telemetryFocusIndex,
  workflowFocusIndex,
  WORKTREE_HOOK_FOCUS_INDEX,
} from "./focus.js";
import { offeredFormattingChoices } from "./formatting-options.js";
import type { InitInputContext } from "./input-context.js";
import { controlledByProjectEslint } from "./project-eslint-checks.js";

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
  const visible = offeredFormattingChoices(proposal.formattingDetection);
  form.setFormatting((current) => {
    const base = current ?? proposal.formatting ?? "managed";
    const index = visible.indexOf(base);
    return visible[(index + offset + visible.length) % visible.length]!;
  });
}

function toggleCheck(
  check: CheckId,
  { form, choices }: InitInputContext,
): void {
  if (controlledByProjectEslint(check, choices.effectiveEslintEngine)) return;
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
  if (proposal.vulnerabilityScanningAvailable) {
    const outageRow = outageFocusIndex(reviewedProposal);
    if (focus === outageRow || focus === outageRow + 1) {
      form.setOsvUnavailable(focus === outageRow ? "block" : "warn");
      return;
    }
  }
  if (focus === reviewFocusIndex(reviewedProposal)) {
    if (!choices.projectTrustRequired) beginReview();
    return;
  }
  const check = CHECK_IDS[focus - firstCheckFocusIndex(reviewedProposal)];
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
  if (hookRows > 0 && focus === INSTALL_HOOK_FOCUS_INDEX) {
    toggleHook(context);
  } else if (hookRows >= 2 && focus === HOOK_OWNER_FOCUS_INDEX) {
    toggleHookOwner(context);
  } else if (hookRows === 3 && focus === WORKTREE_HOOK_FOCUS_INDEX) {
    toggleRepositoryHook(context);
  } else if (focus === formattingFocusIndex(reviewedProposal)) {
    changeFormatting(key.leftArrow ? -1 : 1, context);
  } else if (
    hasFormattingScope(reviewedProposal) &&
    focus === formattingScopeFocusIndex(reviewedProposal)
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
  if (context.form.focus === PROFILE_FOCUS_INDEX && horizontal) {
    changeProfile(key.rightArrow ? 1 : -1, context);
    return;
  }
  if (adjustRow(key, context)) return;
  if (input === " ") activateRow(context);
}
