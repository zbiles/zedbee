import type { Key } from "ink";
import type { InitSelection } from "../init/selection-policy.js";
import type {
  EvaluatedExecutableImports,
  InitProposal,
} from "../init/types.js";
import type { InitChoices, InitForm } from "./init-form.js";
import type { InitOperation } from "./init-operation.js";
import type { InitPhase } from "./init-review.js";
import { handleSetupRow } from "./init-row-input.js";
import { reviewFocusIndex } from "./init-view.js";
import {
  isSgrMouseReport,
  pageScrollStep,
  parseSgrWheelDelta,
} from "./terminal-viewport-model.js";

/** What one render of the prompt gives its key handlers. */
export interface InitInputContext {
  readonly proposal: InitProposal;
  readonly reviewedProposal: InitProposal;
  readonly proposalForSelection: (selection: InitSelection) => InitProposal;
  readonly evaluateExecutableImport:
    | ((signal: AbortSignal) => Promise<EvaluatedExecutableImports | undefined>)
    | undefined;
  readonly evaluation: InitOperation<EvaluatedExecutableImports | undefined>;
  readonly form: InitForm;
  readonly choices: InitChoices;
  readonly phase: InitPhase;
  readonly setPhase: (phase: InitPhase) => void;
  readonly preparingReview: boolean;
  readonly visibleHeight: number;
  readonly scrollBy: (delta: number) => void;
  readonly beginReview: () => void;
  /** Report the decision and close the prompt. */
  readonly decide: (decision: false | InitProposal) => void;
}

/** Wheel and page keys scroll either screen. Returns whether input was used. */
function handleScrollInput(
  input: string,
  key: Key,
  { scrollBy, visibleHeight }: InitInputContext,
): boolean {
  const wheelDelta = parseSgrWheelDelta(input);
  if (isSgrMouseReport(input)) {
    if (wheelDelta !== 0) scrollBy(wheelDelta);
    return true;
  }
  if (key.pageUp || key.pageDown) {
    const direction = key.pageDown ? 1 : -1;
    scrollBy(direction * pageScrollStep(visibleHeight));
    return true;
  }
  return false;
}

function handleReviewInput(
  input: string,
  key: Key,
  { reviewedProposal, scrollBy, setPhase, decide }: InitInputContext,
): void {
  const normalized = input.toLowerCase();
  if (key.upArrow || key.downArrow) {
    scrollBy(key.downArrow ? 1 : -1);
  } else if (normalized === "y" || key.return || input === " ") {
    decide(reviewedProposal);
  } else if (normalized === "n") {
    decide(false);
  } else if (normalized === "b" || key.escape) {
    setPhase("configure");
  }
}

/** The project ESLint shortcuts: engine, trust and full messages. */
function handleEslintKey(
  normalized: string,
  { proposal, form, choices }: InitInputContext,
): boolean {
  const projectEngine = choices.effectiveEslintEngine === "project";
  if (normalized === "l") {
    form.setEslintEngine((value) =>
      (value ?? proposal.eslintEngine ?? "managed") === "managed"
        ? "project"
        : "managed",
    );
  } else if (normalized === "x" && projectEngine) {
    form.setEslintTrust((value) => !value);
  } else if (normalized === "m" && projectEngine) {
    const next = !(
      form.eslintMessages ?? proposal.projectEslintMessages === "full"
    );
    form.setEslintMessages(next);
    form.setEslintMessageTrust(next);
  } else return false;
  return true;
}

/** Trust or evaluate the project's executable formatter settings. */
function handleFormatterKey(
  normalized: string,
  { form, choices, evaluation, evaluateExecutableImport }: InitInputContext,
): boolean {
  const { effectiveFormatting, executableEvaluationAvailable } = choices;
  if (
    normalized === "t" &&
    (effectiveFormatting === "project" || executableEvaluationAvailable)
  ) {
    form.setProjectTrust((value) => !value);
  } else if (
    normalized === "e" &&
    executableEvaluationAvailable &&
    form.projectTrust &&
    evaluateExecutableImport !== undefined
  ) {
    evaluation.start(evaluateExecutableImport, form.setEvaluatedImport);
  } else return false;
  return true;
}

function handleSetupInput(
  input: string,
  key: Key,
  context: InitInputContext,
): void {
  const normalized = input.toLowerCase();
  const { form, choices, reviewedProposal, beginReview, decide } = context;
  if (handleEslintKey(normalized, context)) return;
  if (key.return) {
    // The executable-code disclosure must be confirmed separately.
    if (!choices.projectTrustRequired) beginReview();
    return;
  }
  if (handleFormatterKey(normalized, context)) return;
  if (normalized === "n" || key.escape) {
    decide(false);
  } else if (key.upArrow || key.downArrow) {
    const focusCount = reviewFocusIndex(reviewedProposal) + 1;
    const offset = key.upArrow ? -1 : 1;
    form.setFocus((value) => (value + offset + focusCount) % focusCount);
  } else {
    handleSetupRow(input, key, context);
  }
}

/** Route one key press or mouse report to the screen that is showing. */
export function handleInitInput(
  input: string,
  key: Key,
  context: InitInputContext,
): void {
  const normalized = input.toLowerCase();
  if (input === "\u0003" || (key.ctrl && normalized === "c")) {
    context.decide(false);
    return;
  }
  if (handleScrollInput(input, key, context)) return;
  // Leaving the evaluation action invalidates its result immediately, before
  // any state update or review can observe a late formatter completion.
  if (normalized !== "e") context.evaluation.cancel();
  if (context.preparingReview) {
    if (key.escape) context.decide(false);
    return;
  }
  if (context.phase === "review") handleReviewInput(input, key, context);
  else handleSetupInput(input, key, context);
}
