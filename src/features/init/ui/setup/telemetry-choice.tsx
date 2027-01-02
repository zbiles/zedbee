import { Box } from "ink";
import { choiceMark, focusMarker } from "#src/shared/ui/choice-row.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import { telemetryFocusIndex } from "#src/features/init/state/focus.js";
import type { SetupSectionProps } from "#src/features/init/state/setup/section-props.js";

export function TelemetryChoice({
  proposal,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps) {
  const focused = focus === telemetryFocusIndex(proposal);
  return (
    <Box
      flexDirection="column"
      paddingX={2}
      ref={focused ? activeTargetRef : undefined}
    >
      <TonedText bold tone="primary" color={color}>
        Tracking
      </TonedText>
      <TonedText tone="secondary" color={color}>
        {focusMarker(focused)} {choiceMark(proposal.telemetryEnabled !== false)}{" "}
        Enable usage tracking
      </TonedText>
      <Box paddingLeft={2} flexDirection="column">
        <TonedText tone="secondary" color={color}>
          Share usage, issue types and AI tool detection to improve Swarm
        </TonedText>
        {proposal.telemetryDisabledByEnvironment ? (
          <TonedText tone="muted" color={color}>
            Disabled by your environment settings.
          </TonedText>
        ) : null}
      </Box>
    </Box>
  );
}
