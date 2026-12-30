import { LIMITS } from "../../settings/limits.js";
import type { RefObject } from "react";
import { SetupPanel, ReviewPanel } from "./view.js";
export { PROJECT_PRETTIER_DISCLOSURE, InitActionButton } from "./view.js";
import {
  Text,
  useApp,
  useInput,
  useStdout,
  useWindowSize,
  type DOMElement,
} from "ink";
import type { InitPromptOptions } from "../shared/ink-options.js";
import type { InitSelection } from "../../setup/selection-policy.js";
import type {
  EvaluatedExecutableImports,
  InitProposal,
} from "../../setup/types.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
} from "../../terminal/branded-command-frame.js";
import { TerminalViewport } from "../../terminal/viewport.js";
import type { InitOperationState } from "./operation.js";
import {
  deriveInitChoices,
  useInitForm,
  useSelectedProposal,
  type InitChoices,
  type InitForm,
} from "./form.js";
import { handleInitInput } from "./input.js";
import { useExecutableEvaluation, useInitReview } from "./review.js";
import { useInitScroll, useTerminalMouse } from "./scroll.js";
import { alternateScreenRenderOptions } from "../../terminal/alternate-screen-render.js";
import { runAlternateScreenPrompt } from "../../terminal/alternate-screen-prompt.js";

export interface InitAppProps extends InitPromptOptions {
  readonly proposal: InitProposal;
  readonly terminalSize?: Readonly<{ columns: number; rows: number }>;
  readonly proposalForSelection: (selection: InitSelection) => InitProposal;
  /** Present only when an executable configuration can be consented evaluated. */
  readonly evaluateExecutableImport?: (
    signal: AbortSignal,
  ) => Promise<EvaluatedExecutableImports | undefined>;
  onDecision(decision: false | InitProposal): void;
  readonly prepareReview?: (proposal: InitProposal) => Promise<InitProposal>;
  readonly onMouseCleanupReady?: (cleanup: () => void) => void;
}

export function initMaxFps(): number {
  return LIMITS.terminal.framesPerSecond;
}

export function initRenderOptions() {
  return alternateScreenRenderOptions(initMaxFps());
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

/** Connects the setup panel to the current choices. */
function InitSetupScreen({
  proposal,
  reviewedProposal,
  form,
  choices,
  canEvaluateExecutable,
  width,
  activeTargetRef,
  color,
}: {
  readonly proposal: InitProposal;
  readonly reviewedProposal: InitProposal;
  readonly form: InitForm;
  readonly choices: InitChoices;
  readonly canEvaluateExecutable: boolean;
  readonly width: number;
  readonly activeTargetRef: RefObject<DOMElement | null>;
  readonly color: boolean;
}) {
  const { effectiveFormatting } = choices;
  return (
    <SetupPanel
      proposal={reviewedProposal}
      lastHookSelection={form.lastHookSelection}
      lastRepositorySelection={form.lastRepositorySelection}
      focus={form.focus}
      profile={form.customized ? "custom" : form.baseProfile}
      baseProfile={form.baseProfile}
      selected={form.selected}
      osvUnavailable={form.osvUnavailable}
      formatting={effectiveFormatting}
      detection={proposal.formattingDetection}
      limitations={
        effectiveFormatting === "copy"
          ? (reviewedProposal.formattingImport?.limitations ?? [])
          : []
      }
      trustConfirmed={form.projectTrust}
      canEvaluateExecutable={canEvaluateExecutable}
      evaluatedExecutable={form.evaluatedImport !== undefined}
      width={width}
      activeTargetRef={activeTargetRef}
      color={color}
    />
  );
}

export function InitApp({
  proposal,
  proposalForSelection,
  evaluateExecutableImport,
  projectPrettierTrustStored,
  width,
  terminalSize,
  color,
  onDecision,
  onMouseCleanupReady,
  prepareReview,
}: InitAppProps) {
  const { exit } = useApp();
  const { stdout } = useStdout();
  const liveSize = useWindowSize();
  const columns = terminalSize?.columns ?? liveSize.columns ?? width;
  const rows = terminalSize?.rows ?? liveSize.rows ?? 24;
  const form = useInitForm(proposal, projectPrettierTrustStored);
  const review = useInitReview(prepareReview);
  const { phase, preparingReview } = review;
  const { evaluationState, evaluation } = useExecutableEvaluation();
  const selectedProposal = useSelectedProposal(
    proposal,
    proposalForSelection,
    form,
  );
  const reviewedProposal =
    phase === "review"
      ? (review.preparedReview ?? selectedProposal)
      : selectedProposal;
  const canEvaluateExecutable = evaluateExecutableImport !== undefined;
  const choices = deriveInitChoices(
    proposal,
    form,
    selectedProposal,
    canEvaluateExecutable,
  );
  useTerminalMouse(stdout, onMouseCleanupReady);
  const scroll = useInitScroll({ phase, focus: form.focus, columns, rows });

  useInput((input, key) =>
    handleInitInput(input, key, {
      proposal,
      reviewedProposal,
      proposalForSelection,
      evaluateExecutableImport,
      evaluation,
      form,
      choices,
      phase,
      setPhase: review.setPhase,
      preparingReview,
      visibleHeight: scroll.viewportMetrics.visibleHeight,
      scrollBy: scroll.scrollBy,
      beginReview() {
        if (choices.eslintReviewBlocked) return;
        evaluation.cancel();
        review.openReview(selectedProposal);
      },
      decide(decision) {
        onDecision(decision);
        exit();
      },
    }),
  );

  const panelWidth = brandedCommandContentWidth(columns);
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
          evaluationState={evaluationState}
          preparingReview={preparingReview}
          reviewError={review.reviewError}
        />
        {phase === "configure" ? (
          <InitSetupScreen
            proposal={proposal}
            reviewedProposal={reviewedProposal}
            form={form}
            choices={choices}
            canEvaluateExecutable={canEvaluateExecutable}
            width={panelWidth}
            activeTargetRef={scroll.activeTargetRef}
            color={color}
          />
        ) : (
          <ReviewPanel
            proposal={reviewedProposal}
            width={panelWidth}
            color={color}
          />
        )}
      </BrandedCommandFrame>
    </TerminalViewport>
  );
}

export function runInitPrompt(
  proposal: InitProposal,
  options: InitPromptOptions,
  proposalForSelection: (selection: InitSelection) => InitProposal,
  evaluateExecutableImport?: (
    signal: AbortSignal,
  ) => Promise<EvaluatedExecutableImports | undefined>,
  prepareReview?: (proposal: InitProposal) => Promise<InitProposal>,
): Promise<false | InitProposal> {
  return runAlternateScreenPrompt<false | InitProposal>(
    false,
    options.signal,
    initRenderOptions(),
    (handlers) => (
      <InitApp
        proposal={proposal}
        proposalForSelection={proposalForSelection}
        {...(evaluateExecutableImport === undefined
          ? {}
          : { evaluateExecutableImport })}
        {...options}
        {...(prepareReview === undefined ? {} : { prepareReview })}
        {...handlers}
      />
    ),
  );
}
