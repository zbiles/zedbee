import { Box, Text } from "ink";
import { BrandedCommandPanel } from "#src/shared/ui/branded-command-frame.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import type { ScanProgress } from "#src/features/scan/state/live/progress.js";
import { SummaryChip } from "./summary-chip.js";
import {
  type StatusCounts,
  barTone,
  countStatuses,
} from "#src/features/scan/state/live/status-counts.js";

const CHIPS = [
  { status: "PASS", label: "pass", tone: "pass" },
  { status: "WARN", label: "warn", tone: "warning" },
  { status: "FAIL", label: "fail", tone: "failure" },
] as const;

const CHIP_GAP = 1;
const MINIMUM_INLINE_WIDTH = 23;

function ProgressBar({
  counts,
  total,
  width,
  color,
}: {
  readonly counts: StatusCounts;
  readonly total: number;
  readonly width: number;
  readonly color: boolean;
}) {
  const completed = total - counts.QUEUED - counts.RUNNING;
  const filled = total === 0 ? 0 : Math.round((completed / total) * width);
  return (
    <Box marginBottom={1}>
      <Text>
        <TonedText tone={barTone(counts)} color={color}>
          {"▄".repeat(filled)}
        </TonedText>
        <TonedText tone="divider" color={color}>
          {(color ? "▄" : "▂").repeat(width - filled)}
        </TonedText>
      </Text>
    </Box>
  );
}

function SummaryChips({
  counts,
  width,
  color,
}: {
  readonly counts: StatusCounts;
  readonly width: number;
  readonly color: boolean;
}) {
  const inline = width >= MINIMUM_INLINE_WIDTH;
  const available = width - CHIP_GAP * (CHIPS.length - 1);
  const base = Math.floor(available / CHIPS.length);
  const remainder = available % CHIPS.length;
  return (
    <Box flexDirection={inline ? "row" : "column"} gap={CHIP_GAP}>
      {CHIPS.map(({ status, label, tone }, index) => (
        <SummaryChip
          key={label}
          count={counts[status]}
          label={label}
          width={inline ? base + (index < remainder ? 1 : 0) : width}
          tone={tone}
          color={color}
        />
      ))}
    </Box>
  );
}

export function SummaryPanel({
  progress,
  color,
  width,
}: {
  readonly progress: ScanProgress;
  readonly color: boolean;
  readonly width: number;
}) {
  const counts = countStatuses(progress);
  const groupWidth = Math.max(1, width - 6);
  return (
    <BrandedCommandPanel
      title={progress.parent ? "PARENT SUMMARY" : "SUMMARY"}
      width={width}
      color={color}
    >
      <Box flexDirection="column" paddingX={2}>
        <ProgressBar
          counts={counts}
          total={progress.states.size}
          width={groupWidth}
          color={color}
        />
        <SummaryChips counts={counts} width={groupWidth} color={color} />
        <Box paddingX={2}>
          <Text> </Text>
        </Box>
      </Box>
    </BrandedCommandPanel>
  );
}
