import { Text, useApp, useInput } from "ink";
import type { InitSelection } from "../domain/selection-policy.js";
import type {
  EvaluatedExecutableImports,
  InitProposal,
} from "../domain/types.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
} from "../../../shared/ui/branded-command-frame.js";
import { useTerminalMouse } from "../../../shared/ui/use-terminal-mouse.js";
import {
  useTerminalSize,
  type TerminalSize,
} from "../../../shared/ui/use-terminal-size.js";
import { TerminalViewport } from "../../../shared/ui/viewport.js";
import type { InitPromptOptions } from "../state/prompt-options.js";
import type { InitOperationState } from "../state/operation.js";
import {
  deriveInitChoices,
  useInitForm,
  useSelectedProposal,
} from "../state/form.js";
import { handleInitInput } from "../state/input.js";
import {
  useExecutableEvaluation,
  useInitReview,
} from "../state/review-state.js";
import { ReviewPanel } from "./review/panel.js";
import { useInitScroll } from "../state/scroll.js";
import { SetupPanel } from "./setup/panel.js";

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

/** Progress and errors from the prompt's async steps. */
function InitStatusLines({
  evaluationState,
  preparingReview,
  reviewError,
}: {
  readonly evaluationState: InitOperationState;
  readonly preparingReview: boolean;
  readonly reviewError: string | undefined;
}) {
  return (
    <>
      {evaluationState.status === "evaluating" ? (
        <Text>Evaluating executable settings...</Text>
      ) : null}
      {evaluationState.status === "error" ? (
        <Text>{evaluationState.message}</Text>
      ) : null}
      {preparingReview ? <Text>Preparing review...</Text> : null}
      {reviewError === undefined ? null : <Text>{reviewError}</Text>}
    </>
  );
}

/** The choices so far, the proposal they make, and the async steps. */
function useInitState({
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

type InitState = ReturnType<typeof useInitState>;

function useInitKeys(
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

export function InitApp(props: InitAppProps) {
  const { proposal, width, terminalSize, color } = props;
  const size = useTerminalSize({ columns: width, rows: 24 }, terminalSize);
  const state = useInitState(props);
  const { form, review, reviewedProposal } = state;
  const { phase } = review;
  useTerminalMouse(props.onMouseCleanupReady);
  const scroll = useInitScroll({ ...size, phase, focus: form.focus });
  useInitKeys(props, state, scroll);

  const { columns, rows } = size;
  const panel = {
    proposal: reviewedProposal,
    width: brandedCommandContentWidth(columns),
    color,
  };
  return (
    <TerminalViewport
      key={phase}
      width={columns}
      height={rows}
      offset={scroll.activeOffset}
      color={color}
      contentRef={scroll.contentRef}
      onOffsetChange={scroll.setActiveOffset}
      onMetricsChange={scroll.setViewportMetrics}
    >
      <BrandedCommandFrame width={columns} color={color}>
        <InitStatusLines
          evaluationState={state.evaluationState}
          preparingReview={review.preparingReview}
          reviewError={review.reviewError}
        />
        {phase === "configure" ? (
          <SetupPanel
            {...panel}
            form={form}
            choices={state.choices}
            detection={proposal.formattingDetection}
            canEvaluateExecutable={state.canEvaluateExecutable}
            activeTargetRef={scroll.activeTargetRef}
          />
        ) : (
          <ReviewPanel {...panel} />
        )}
      </BrandedCommandFrame>
    </TerminalViewport>
  );
}
