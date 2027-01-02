import { Box } from "ink";
import { choiceMark, focusMarker } from "#src/shared/ui/choice-row.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import { workflowFocusIndex } from "#src/features/init/state/focus.js";
import type { SetupSectionProps } from "#src/features/init/state/setup/section-props.js";

/** The GitHub workflow choice, or why it is not offered. */
export function WorkflowChoice({
  proposal,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps) {
  const focused = focus === workflowFocusIndex(proposal);
  return (
    <Box flexDirection="column" paddingX={2}>
      {proposal.workflowAvailable === true ? (
        <>
          <Box ref={focused ? activeTargetRef : undefined}>
            <TonedText tone="secondary" color={color}>
              {focusMarker(focused)}{" "}
              {choiceMark(proposal.workflow === "github")} Add GitHub
              pull-request workflow
            </TonedText>
          </Box>
          <Box paddingLeft={2}>
            <TonedText tone="secondary" color={color}>
              Create .github/workflows/zedbee.yml to run pull-request scans and
              upload reports.
            </TonedText>
          </Box>
        </>
      ) : null}
      {proposal.workflowMessage === undefined ? null : (
        <Box paddingLeft={2}>
          <TonedText tone="secondary" color={color}>
            {proposal.workflowMessage}
          </TonedText>
        </Box>
      )}
    </Box>
  );
}
