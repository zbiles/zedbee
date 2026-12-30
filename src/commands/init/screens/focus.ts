import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import type { InitProposal } from "../../../setup/types.js";

/** The focusable setup rows, top to bottom: profile first, review last. */
export const PROFILE_FOCUS_INDEX = 0;
export const INSTALL_HOOK_FOCUS_INDEX = 1;
export const HOOK_OWNER_FOCUS_INDEX = 2;
export const WORKTREE_HOOK_FOCUS_INDEX = 3;

const OUTAGE_ROWS = 2;

export function hookFocusCount(proposal: InitProposal): number {
  if (proposal.hookChoices === undefined) return 0;
  if (
    proposal.hook === "none" ||
    !proposal.hookChoices.includes("tracked") ||
    (!proposal.hookChoices.includes("raw") &&
      !proposal.hookChoices.includes("husky"))
  )
    return 1;
  return proposal.hookChoices.includes("repository") &&
    (proposal.hookSelection === "tracked" ||
      proposal.hookSelection === "repository")
    ? 3
    : 2;
}

export function firstCheckFocusIndex(proposal: InitProposal): number {
  return 1 + hookFocusCount(proposal);
}

export function outageFocusIndex(proposal: InitProposal): number {
  return firstCheckFocusIndex(proposal) + CHECK_IDS.length;
}

export function formattingFocusIndex(proposal: InitProposal): number {
  return (
    outageFocusIndex(proposal) +
    (proposal.vulnerabilityScanningAvailable ? OUTAGE_ROWS : 0)
  );
}

export function hasFormattingScope(proposal: InitProposal): boolean {
  return (
    proposal.formattingScope !== undefined &&
    (proposal.formattingScopeRoots?.length ?? 0) > 0 &&
    !proposal.formattingScopeRoots?.includes(".")
  );
}

export function formattingScopeFocusIndex(proposal: InitProposal): number {
  return formattingFocusIndex(proposal) + 1;
}

export function workflowFocusIndex(proposal: InitProposal): number {
  return (
    formattingFocusIndex(proposal) + 1 + (hasFormattingScope(proposal) ? 1 : 0)
  );
}

export function telemetryFocusIndex(proposal: InitProposal): number {
  return (
    workflowFocusIndex(proposal) + (proposal.workflowAvailable === true ? 1 : 0)
  );
}

export function reviewFocusIndex(proposal: InitProposal): number {
  return telemetryFocusIndex(proposal) + 1;
}
