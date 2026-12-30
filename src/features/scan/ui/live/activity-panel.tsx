import { Box, Text } from "ink";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import type { ActivityEntry } from "../../state/live/activity.js";

const STARTUP_ACTIVITY: readonly ActivityEntry[] = [
  { key: "startup", text: "Starting scan…", tone: "muted" },
];

export function ActivityPanel({
  activity,
  color,
  width,
}: {
  readonly activity: readonly ActivityEntry[];
  readonly color: boolean;
  readonly width: number;
}) {
  const entries = activity.length > 0 ? activity : STARTUP_ACTIVITY;
  return (
    <BrandedCommandPanel
      title="ACTIVITY"
      width={width}
      color={color}
      minHeight={8}
    >
      <Box
        flexDirection="column"
        flexGrow={1}
        justifyContent="flex-end"
        paddingX={2}
      >
        {entries.map(({ key, text, tone }, index) => (
          <Text key={`${key}-${index}`}>
            <TonedText tone={tone} color={color}>
              ■
            </TonedText>
            <TonedText tone="secondary" color={color}>
              {" "}
              {text}
            </TonedText>
          </Text>
        ))}
      </Box>
    </BrandedCommandPanel>
  );
}
