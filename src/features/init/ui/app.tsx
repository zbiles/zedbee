import { useInitState, useInitKeys } from "../state/use-init.js";
import { Text } from "ink";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
} from "../../../shared/ui/branded-command-frame.js";
import { useTerminalMouse } from "../../../shared/ui/use-terminal-mouse.js";
import { useTerminalSize } from "../../../shared/ui/use-terminal-size.js";
import { TerminalViewport } from "../../../shared/ui/viewport.js";
import type { InitOperationState } from "../state/operation.js";
import { ReviewPanel } from "./review/panel.js";
import { useInitScroll } from "../state/scroll.js";
import { SetupPanel } from "./setup/panel.js";
import type { InitAppProps } from "../state/use-init.js";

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
