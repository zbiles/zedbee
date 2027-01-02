import { Box, Text } from "ink";
import { BrandedCommandPanel } from "#src/shared/ui/branded-command-frame.js";
import { PanelItems } from "#src/shared/ui/panel-items.js";
import { StatusRow } from "#src/shared/ui/status-row.js";
import { ZEDBEE_THEME } from "#src/shared/ui/theme.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import {
  runningIcon,
  secondsText,
  statusIcon,
  statusText,
  statusTone,
  type CheckState,
  type LiveClock,
} from "#src/features/scan/state/live/check-status.js";
import type { ScanProgress } from "#src/features/scan/state/live/progress.js";
import {
  type LivePhase,
  phaseHeading,
  visiblePhase,
} from "#src/features/scan/state/live/phase.js";

function PhaseLines({
  phase,
  comparingParent,
  clock,
  color,
}: {
  readonly phase: LivePhase;
  readonly comparingParent: boolean;
  readonly clock: LiveClock;
  readonly color: boolean;
}) {
  return (
    <Box flexDirection="column" paddingX={2}>
      <TonedText tone="primary" color={color}>
        {phaseHeading(phase.finalizing, comparingParent)}
      </TonedText>
      <TonedText tone="secondary" color={color}>
        <TonedText tone="pass" color={color}>
          {runningIcon(clock, 0)}
        </TonedText>{" "}
        {phase.label}
        <TonedText tone="muted" color={color}>
          {" "}
          ({secondsText(phase.elapsedMs)})
        </TonedText>
      </TonedText>
    </Box>
  );
}

function CheckRow({
  state,
  index,
  clock,
  color,
}: {
  readonly state: CheckState;
  readonly index: number;
  readonly clock: LiveClock;
  readonly color: boolean;
}) {
  return (
    <StatusRow
      icon={statusIcon(state.status, clock, index)}
      label={state.id}
      labelTone={state.status === "QUEUED" ? "muted" : "primary"}
      status={statusText(state, clock)}
      statusTone={statusTone(state.status)}
      color={color}
    />
  );
}

export function CheckPanel({
  progress,
  clock,
  color,
  width,
}: {
  readonly progress: ScanProgress;
  readonly clock: LiveClock;
  readonly color: boolean;
  readonly width: number;
}) {
  const { parent } = progress;
  const phase = visiblePhase(progress, clock);
  const fullHeading = `CHECKS (${secondsText(clock.elapsedMs)})`;
  const heading = width >= fullHeading.length + 6 ? fullHeading : "CHECKS";
  return (
    <BrandedCommandPanel title={heading} width={width} color={color}>
      {parent && (
        <Box paddingX={2}>
          <Text>
            Parent {parent.number} of {parent.total}
          </Text>
        </Box>
      )}
      {phase === undefined ? null : (
        <PhaseLines
          phase={phase}
          comparingParent={parent !== undefined}
          clock={clock}
          color={color}
        />
      )}
      <PanelItems
        items={[...progress.states.values()]}
        itemKey={(state) => state.id}
        renderItem={(state, index) => (
          <CheckRow state={state} index={index} clock={clock} color={color} />
        )}
        width={width}
        color={color}
        ruleTone={ZEDBEE_THEME.divider}
      />
      <Box paddingX={2}>
        <Text> </Text>
      </Box>
    </BrandedCommandPanel>
  );
}
