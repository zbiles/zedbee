import { useState } from "react";
import { Box, Text, useApp, useInput } from "ink";
import { hasApplicableFixes as planHasApplicableFixes } from "../../../fixes/availability.js";
import type { FixPlan } from "../../../fixes/types.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
} from "../../../terminal/branded-command-frame.js";
import {
  isCancellationInput,
  viewportScrollDelta,
} from "../../../terminal/prompt-input.js";
import { useFocusReveal } from "../../../terminal/use-focus-reveal.js";
import { useTerminalMouse } from "../../../terminal/use-terminal-mouse.js";
import {
  useTerminalSize,
  type TerminalSize,
} from "../../../terminal/use-terminal-size.js";
import { useViewportScroll } from "../../../terminal/use-viewport-scroll.js";
import { TerminalViewport } from "../../../terminal/viewport.js";
import type { FixPromptOptions } from "../../shared/ink-options.js";
import { CheckStatusPanel } from "./check-status-panel.js";
import { FixActions } from "./fix-actions.js";
import { FixPlanPanel } from "./fix-plan-panel.js";

export interface FixAppProps extends FixPromptOptions {
  readonly plan: FixPlan;
  readonly terminalSize?: TerminalSize;
  readonly reportPath?: string;
  onDecision(decision: boolean): void;
  readonly onMouseCleanupReady?: (cleanup: () => void) => void;
}

/** Scrolls the plan, moves between the buttons and activates one. */
function useFixKeys({
  scroll: { viewportMetrics, scrollBy },
  toggleFocus,
  activate,
  cancel,
}: {
  readonly scroll: ReturnType<typeof useViewportScroll>;
  readonly toggleFocus: () => void;
  readonly activate: () => void;
  readonly cancel: () => void;
}): void {
  const { contentHeight, visibleHeight } = viewportMetrics;
  useInput((input, key) => {
    const scrollDelta = viewportScrollDelta(input, key, visibleHeight);
    if (scrollDelta !== undefined) {
      if (scrollDelta !== 0) scrollBy(scrollDelta);
    } else if (isCancellationInput(input, key)) {
      cancel();
    } else if (key.tab || key.leftArrow || key.rightArrow) {
      toggleFocus();
    } else if (key.upArrow || key.downArrow) {
      if (contentHeight > visibleHeight) scrollBy(key.downArrow ? 1 : -1);
      else toggleFocus();
    } else if (key.return || input === " ") {
      activate();
    }
  });
}

function CheckStatusSection({
  plan,
  width,
  color,
}: {
  readonly plan: FixPlan;
  readonly width: number;
  readonly color: boolean;
}) {
  if (plan.checks === undefined || plan.checks.length === 0) return null;
  return (
    <>
      <Text> </Text>
      <CheckStatusPanel
        checks={plan.checks}
        width={width}
        color={color}
        footer="No files have been changed."
      />
    </>
  );
}

export function FixApp({
  plan,
  width,
  terminalSize,
  color,
  reportPath,
  onDecision,
  onMouseCleanupReady,
}: FixAppProps) {
  const { exit } = useApp();
  const size = useTerminalSize({ columns: width, rows: 24 }, terminalSize);
  const { columns, rows } = size;
  const [focus, setFocus] = useState(0);
  const [offset, setOffset] = useState(0);
  const scroll = useViewportScroll(rows, setOffset);
  useTerminalMouse(onMouseCleanupReady);
  const { activeTargetRef, contentRef } = useFocusReveal({
    ...size,
    focus,
    offset,
    setOffset,
  });
  const hasApplicableFixes = planHasApplicableFixes(plan);
  const decide = (decision: boolean): void => {
    onDecision(decision);
    exit();
  };
  useFixKeys({
    scroll,
    toggleFocus() {
      if (hasApplicableFixes) setFocus((current) => (current + 1) % 2);
    },
    activate: () => decide(hasApplicableFixes && focus === 0),
    cancel: () => decide(false),
  });
  const panel = { width: brandedCommandContentWidth(columns), color };

  return (
    <TerminalViewport
      width={columns}
      height={rows}
      offset={offset}
      color={color}
      contentRef={contentRef}
      onOffsetChange={setOffset}
      onMetricsChange={scroll.setViewportMetrics}
    >
      <BrandedCommandFrame width={columns} color={color}>
        <Box flexDirection="column">
          <FixPlanPanel plan={plan} reportPath={reportPath} {...panel} />
          <CheckStatusSection plan={plan} {...panel} />
          <Text> </Text>
          <FixActions
            hasApplicableFixes={hasApplicableFixes}
            focus={focus}
            activeTargetRef={activeTargetRef}
            {...panel}
          />
        </Box>
      </BrandedCommandFrame>
    </TerminalViewport>
  );
}
