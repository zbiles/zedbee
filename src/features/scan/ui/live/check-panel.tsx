import { Box, Text } from "ink";
import { SCAN_PHASE_LABELS } from "../../../reports/index.js";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import { PanelItems } from "../../../../shared/ui/panel-items.js";
import { StatusRow } from "../../../../shared/ui/status-row.js";
import { ZEDBEE_THEME } from "../../../../shared/ui/theme.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import {
  runningIcon,
  secondsText,
  statusIcon,
  statusText,
  statusTone,
  type CheckState,
  type LiveClock,
} from "../../state/live/check-status.js";
import type { ScanProgress } from "../../state/live/progress.js";

interface LivePhase {
  readonly label: string;
  readonly elapsedMs: number;
  readonly finalizing: boolean;
}

/** The phase to show: always, except while dispatched checks are listed. */
function visiblePhase(
  { phase, states }: ScanProgress,
  { now, elapsedMs }: LiveClock,
): LivePhase | undefined {
  if (states.size > 0 && (phase === undefined || phase.name === "dispatch")) {
    return undefined;
  }
  if (phase === undefined) {
    return { label: "Starting scan…", elapsedMs, finalizing: false };
  }
  return {
    label: SCAN_PHASE_LABELS[phase.name],
    elapsedMs: Math.max(0, now - phase.startedAt),
    finalizing: phase.name === "policy-evaluation" || phase.name === "cleanup",
  };
}

function phaseHeading(finalizing: boolean, comparingParent: boolean): string {
  if (comparingParent) {
    return finalizing
      ? "Finishing parent comparison"
      : "Preparing parent comparison";
  }
  return finalizing ? "Finalizing scan" : "Preparing scan";
}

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
