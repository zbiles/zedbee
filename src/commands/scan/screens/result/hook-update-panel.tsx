import { Box, Text } from "ink";
import {
  hookUpdateNotice,
  HOOK_UPDATE_TITLE,
} from "../../../../features/hooks/index.js";
import type { ScanReport } from "../../../../features/reports/index.js";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";

const INIT_COMMAND = "zedbee init";

/**
 * The remediation is rendered verbatim — every notice is already a complete
 * sentence, so nothing is sliced off it. `zedbee init` is bolded only where it
 * actually appears; the rest of the text prints exactly as written.
 */
function HookRemediation({
  remediation,
  color,
}: {
  readonly remediation: string;
  readonly color: boolean;
}) {
  const [first, ...rest] = remediation.split(INIT_COMMAND);
  return (
    <TonedText tone="primary" color={color}>
      {first}
      {rest.flatMap((part, index) => [
        <Text bold key={`init-${index}`}>
          {INIT_COMMAND}
        </Text>,
        part,
      ])}
    </TonedText>
  );
}

export function HookUpdatePanel({
  report,
  width,
  color,
}: {
  readonly report: ScanReport;
  readonly width: number;
  readonly color: boolean;
}) {
  const hookUpdate = hookUpdateNotice(report);
  if (hookUpdate === undefined) return null;
  return (
    <BrandedCommandPanel title={HOOK_UPDATE_TITLE} width={width} color={color}>
      <Box flexDirection="column" paddingX={2} marginY={1}>
        <TonedText tone="primary" color={color}>
          {hookUpdate.message}
        </TonedText>
        <HookRemediation remediation={hookUpdate.remediation} color={color} />
      </Box>
    </BrandedCommandPanel>
  );
}
