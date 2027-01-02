import { Box, Text } from "ink";
import {
  OSV_NETWORK_DISCLOSURE,
  type InitProposal,
} from "#src/features/init/contract/types.js";
import { TonedText } from "#src/shared/ui/toned-text.js";

const HEADING = "NETWORK DISCLOSURE: ";

function wordWrappedLineCount(value: string, width: number): number {
  let lines = 1;
  let lineLength = 0;
  for (const word of value.split(" ")) {
    if (lineLength === 0) {
      lineLength = word.length;
    } else if (lineLength + word.length + 1 <= width) {
      lineLength += word.length + 1;
    } else {
      lines += 1;
      lineLength = word.length;
    }
  }
  return lines;
}

/** Reserves the disclosure's height even when no network check is selected. */
export function NetworkDisclosures({
  proposal,
  width,
  color,
}: {
  readonly proposal: InitProposal;
  readonly width: number;
  readonly color: boolean;
}) {
  const disclosure =
    proposal.networkChecks[0]?.disclosure ?? OSV_NETWORK_DISCLOSURE;
  const disclosureHeight = wordWrappedLineCount(
    HEADING + disclosure,
    Math.max(1, width - 6),
  );
  return (
    <Box flexDirection="column" paddingX={2} height={disclosureHeight + 1}>
      <Text> </Text>
      {proposal.networkChecks.map((check) => (
        <Text key={check.id}>
          <TonedText bold tone="warning" color={color}>
            {HEADING}
          </TonedText>
          <TonedText tone="secondary" color={color}>
            {check.disclosure}
          </TonedText>
        </Text>
      ))}
    </Box>
  );
}
