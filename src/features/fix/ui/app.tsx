import { useFixKeys } from "../state/use-fix-keys.js";
import { useState } from "react";
import { Box, Text, useApp } from "ink";
import { hasApplicableFixes as planHasApplicableFixes } from "../domain/availability.js";
import type { FixPlan } from "../contract/types.js";
import {
  brandedCommandContentWidth,
  BrandedCommandFrame,
} from "../../../shared/ui/branded-command-frame.js";
import { useFocusReveal } from "../../../shared/ui/use-focus-reveal.js";
import { useTerminalMouse } from "../../../shared/ui/use-terminal-mouse.js";
import {
  useTerminalSize,
  type TerminalSize,
} from "../../../shared/ui/use-terminal-size.js";
import { useViewportScroll } from "../../../shared/ui/use-viewport-scroll.js";
import { TerminalViewport } from "../../../shared/ui/viewport.js";
import type { FixPromptOptions } from "../state/prompt-options.js";
import { CheckStatusPanel } from "./check-status-panel.js";
import { FixActions } from "./fix-actions.js";
import { FixPlanPanel } from "./fix-plan-panel.js";

interface FixAppProps extends FixPromptOptions {
  readonly plan: FixPlan;
  readonly terminalSize?: TerminalSize;
  readonly reportPath?: string;
  onDecision(decision: boolean): void;
  readonly onMouseCleanupReady?: (cleanup: () => void) => void;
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
  if (plan.checks.length === 0) return null;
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
