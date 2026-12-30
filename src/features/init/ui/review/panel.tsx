import { Box, Text } from "ink";
import type { InitProposal } from "../../contract/types.js";
import type { InitFileChange } from "../../../../shared/file-change.js";
import {
  BrandedCommandPanel,
  BrandedCommandPanelRule,
} from "../../../../shared/ui/branded-command-frame.js";
import { KeyHints } from "../../../../shared/ui/key-hints.js";
import { PanelItems } from "../../../../shared/ui/panel-items.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import { InitActionButton } from "../action-button.js";
import {
  initFileDescription,
  isHuskyRuntimeFile,
} from "../../state/review/file-description.js";
import { ReviewSummary } from "./summary.js";

function PlannedFile({
  file,
  showDiff,
  color,
}: {
  readonly file: InitFileChange;
  readonly showDiff: boolean;
  readonly color: boolean;
}) {
  return (
    <Box flexDirection="column" paddingX={2}>
      <TonedText bold tone="primary" color={color}>
        {file.relativePath}
      </TonedText>
      <TonedText tone="secondary" color={color}>
        {initFileDescription(file)}
      </TonedText>
      <Text> </Text>
      {showDiff ? <Text>{file.diff}</Text> : null}
    </Box>
  );
}

function ReviewActions({
  hooksPathChange,
  color,
}: {
  readonly hooksPathChange: InitProposal["hooksPathChange"];
  readonly color: boolean;
}) {
  return (
    <>
      <InitActionButton label="APPLY CHANGES" focused color={color} />
      {hooksPathChange === undefined ? null : (
        <Box paddingX={2}>
          <Text>
            Activate Git hooks: core.hooksPath → {hooksPathChange.after}. Commit
            the tracked hook and installer files to share them with teammates.
          </Text>
        </Box>
      )}
      <Text> </Text>
      <KeyHints color={color}>
        Space/Enter/Y Apply · Esc/B Back · N Cancel
      </KeyHints>
      <Text> </Text>
    </>
  );
}

export function ReviewPanel({
  proposal,
  width,
  color,
}: {
  readonly proposal: InitProposal;
  readonly width: number;
  readonly color: boolean;
}) {
  const { hooksPathChange } = proposal;
  return (
    <BrandedCommandPanel title="REVIEW CHANGES" width={width} color={color}>
      <ReviewSummary proposal={proposal} color={color} />
      <BrandedCommandPanelRule width={width} color={color} />
      <PanelItems
        items={proposal.files}
        itemKey={(file) => file.relativePath}
        renderItem={(file) => (
          <PlannedFile
            file={file}
            showDiff={
              hooksPathChange !== undefined && !isHuskyRuntimeFile(file)
            }
            color={color}
          />
        )}
        width={width}
        color={color}
      />
      <Box paddingX={2} marginY={1}>
        <TonedText tone="secondary" color={color}>
          Usage tracking:{" "}
          {proposal.telemetryEnabled !== false ? "enabled" : "disabled"} (this
          installation)
        </TonedText>
      </Box>
      <ReviewActions hooksPathChange={hooksPathChange} color={color} />
    </BrandedCommandPanel>
  );
}
