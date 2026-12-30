import { useApp, useInput } from "ink";
import { deriveInitChoices, useInitForm, useSelectedProposal } from "./form.js";
import { handleInitInput } from "./input.js";
import { useExecutableEvaluation, useInitReview } from "./review-state.js";
import { useInitScroll } from "./scroll.js";
import type { TerminalSize } from "../../../shared/ui/use-terminal-size.js";
import type { InitSelection } from "../domain/selection-policy.js";
import type {
  InitProposal,
  EvaluatedExecutableImports,
} from "../contract/types.js";
import type { InitPromptOptions } from "./prompt-options.js";

export interface InitAppProps extends InitPromptOptions {
  readonly proposal: InitProposal;
  readonly terminalSize?: TerminalSize;
  readonly proposalForSelection: (selection: InitSelection) => InitProposal;
  /** Present only when an executable configuration can be consented evaluated. */
  readonly evaluateExecutableImport?: (
    signal: AbortSignal,
  ) => Promise<EvaluatedExecutableImports | undefined>;
  onDecision(decision: false | InitProposal): void;
  readonly prepareReview?: (proposal: InitProposal) => Promise<InitProposal>;
  readonly onMouseCleanupReady?: (cleanup: () => void) => void;
}

/** The choices so far, the proposal they make, and the async steps. */
export function useInitState({
  proposal,
  proposalForSelection,
  evaluateExecutableImport,
  projectPrettierTrustStored,
  prepareReview,
}: InitAppProps) {
  const form = useInitForm(proposal, projectPrettierTrustStored);
  const review = useInitReview(prepareReview);
  const { evaluationState, evaluation } = useExecutableEvaluation();
  const selectedProposal = useSelectedProposal(
    proposal,
    proposalForSelection,
    form,
  );
  const reviewedProposal =
    review.phase === "review"
      ? (review.preparedReview ?? selectedProposal)
      : selectedProposal;
  const canEvaluateExecutable = evaluateExecutableImport !== undefined;
  const choices = deriveInitChoices(
    proposal,
    form,
    selectedProposal,
    canEvaluateExecutable,
  );
  const beginReview = (): void => {
    if (choices.eslintReviewBlocked) return;
    evaluation.cancel();
    review.openReview(selectedProposal);
  };
  return {
    form,
    choices,
    review,
    evaluation,
    evaluationState,
    reviewedProposal,
    canEvaluateExecutable,
    beginReview,
  };
}

export type InitState = ReturnType<typeof useInitState>;

export function useInitKeys(
  { proposal, proposalForSelection, ...props }: InitAppProps,
  state: InitState,
  scroll: ReturnType<typeof useInitScroll>,
): void {
  const { exit } = useApp();
  const { phase, setPhase, preparingReview } = state.review;
  useInput((input, key) =>
    handleInitInput(input, key, {
      proposal,
      reviewedProposal: state.reviewedProposal,
      proposalForSelection,
      evaluateExecutableImport: props.evaluateExecutableImport,
      evaluation: state.evaluation,
      form: state.form,
      choices: state.choices,
      phase,
      setPhase,
      preparingReview,
      visibleHeight: scroll.viewportMetrics.visibleHeight,
      scrollBy: scroll.scrollBy,
      beginReview: state.beginReview,
      decide(decision) {
        props.onDecision(decision);
        exit();
      },
    }),
  );
}
