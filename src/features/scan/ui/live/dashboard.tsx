import type { ReactNode } from "react";
import { Box, Text } from "ink";
import type { ScanEvent } from "../../../../checks/dispatch/events.js";
import {
  BrandFrame,
  pixelBrandWidth,
  type BrandLayout,
} from "../../../../shared/ui/brand-frame.js";
import { ZEDBEE_THEME } from "../../../../shared/ui/theme.js";
import { ActivityPanel } from "./activity-panel.js";
import { CheckPanel } from "./check-panel.js";
import {
  createScanProgress,
  type ScanProgress,
} from "../../state/live/progress.js";
import { SummaryPanel } from "./summary-panel.js";

function dashboardLayout(width: number) {
  const frameWidth = Math.max(1, width - 2);
  const wide = width >= 88;
  const narrow = frameWidth < 40;
  const contentWidth = Math.max(1, frameWidth - 4 - (narrow ? 1 : 3));
  return {
    frameWidth,
    wide,
    narrow,
    panelWidth: wide ? Math.floor((contentWidth - 2) / 2) : contentWidth,
  };
}

function brandLayout(
  width: number,
  frameWidth: number,
  plain: boolean,
): BrandLayout {
  const compact = width < 129;
  const showBee = width >= 69;
  const inline = plain && frameWidth - 7 >= 12;
  const plainWidth = inline ? "ZEDBEE SWARM".length : "ZEDBEE".length;
  return {
    width: plain ? plainWidth : pixelBrandWidth(compact, showBee),
    marginY: showBee ? 2 : 1,
    compact,
    plain,
    inline,
    showBee,
  };
}

function StackedPanel({ children }: { readonly children: ReactNode }) {
  return (
    <Box>
      {children}
      <Text> </Text>
    </Box>
  );
}

/** Checks beside the other two panels when wide, else all three stacked. */
function PanelLayout({
  wide,
  checks,
  activity,
  summary,
}: {
  readonly wide: boolean;
  readonly checks: ReactNode;
  readonly activity: ReactNode;
  readonly summary: ReactNode;
}) {
  if (wide) {
    return (
      <Box flexDirection="row">
        {checks}
        <Box width={2} />
        <Box flexDirection="column" gap={0}>
          {activity}
          {summary}
        </Box>
      </Box>
    );
  }
  return (
    <Box flexDirection="column" gap={1}>
      <StackedPanel>{checks}</StackedPanel>
      <StackedPanel>{activity}</StackedPanel>
      <StackedPanel>{summary}</StackedPanel>
    </Box>
  );
}

export function LiveDashboard({
  events = [],
  progress = createScanProgress(events),
  startedAt,
  elapsedMs,
  width,
  color,
  animations,
}: {
  events?: readonly ScanEvent[];
  progress?: ScanProgress;
  startedAt?: number;
  elapsedMs: number;
  width: number;
  color: boolean;
  animations: boolean;
}) {
  const clock = { now: (startedAt ?? 0) + elapsedMs, elapsedMs, animations };
  const { frameWidth, wide, narrow, panelWidth } = dashboardLayout(width);
  const brand = brandLayout(width, frameWidth, narrow);
  const sideWidth = Math.max(1, panelWidth - 1);
  return (
    <Box
      width={width}
      paddingLeft={1}
      paddingRight={1}
      paddingTop={brand.showBee ? 2 : 0}
    >
      <BrandFrame
        width={frameWidth}
        color={color}
        brand={brand}
        borderBackground={ZEDBEE_THEME.surface}
        paddingLeft={narrow ? 1 : 2}
        paddingRight={narrow ? 0 : 1}
      >
        <PanelLayout
          wide={wide}
          checks={
            <CheckPanel
              progress={progress}
              clock={clock}
              color={color}
              width={panelWidth}
            />
          }
          activity={
            <ActivityPanel
              activity={progress.activity}
              color={color}
              width={sideWidth}
            />
          }
          summary={
            <SummaryPanel progress={progress} color={color} width={sideWidth} />
          }
        />
      </BrandFrame>
    </Box>
  );
}
