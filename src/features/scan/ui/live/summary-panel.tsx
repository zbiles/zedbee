import { Box, Text } from "ink";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import type { ThemeTone } from "../../../../shared/ui/theme.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import type { LiveStatus } from "../../state/live/check-status.js";
import type { ScanProgress } from "../../state/live/progress.js";
import { SummaryChip } from "./summary-chip.js";

const CHIPS = [
  { status: "PASS", label: "pass", tone: "pass" },
  { status: "WARN", label: "warn", tone: "warning" },
  { status: "FAIL", label: "fail", tone: "failure" },
] as const;

const CHIP_GAP = 1;
const MINIMUM_INLINE_WIDTH = 23;

type StatusCounts = Readonly<Record<LiveStatus, number>>;

function countStatuses({ states }: ScanProgress): StatusCounts {
  const counts: Record<LiveStatus, number> = {
    QUEUED: 0,
    RUNNING: 0,
    PASS: 0,
    WARN: 0,
    FAIL: 0,
    SKIPPED: 0,
    INCOMPLETE: 0,
  };
  for (const { status } of states.values()) counts[status] += 1;
  return counts;
}

function barTone(counts: StatusCounts): ThemeTone {
  if (counts.FAIL > 0) return "failure";
  if (counts.WARN > 0 || counts.INCOMPLETE > 0) return "warning";
  return counts.PASS === 0 && counts.SKIPPED > 0 ? "muted" : "pass";
}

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
