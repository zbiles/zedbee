import { Box, Text } from "ink";
import type { ProjectInstallTarget } from "../../../../setup/install-project.js";
import { BrandedCommandPanel } from "../../../../shared/ui/branded-command-frame.js";
import { focusMarker } from "../../../../shared/ui/choice-row.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import { InitActionButton } from "../action-button.js";

interface ProjectPanelProps {
  readonly targets: readonly ProjectInstallTarget[];
  readonly selected: number;
  readonly visibleTargets: number;
  readonly busy: boolean;
  readonly error: string | undefined;
  readonly width: number;
  readonly color: boolean;
}

/** The folders around the selected one, as many as the screen has room for. */
function TargetList({
  targets,
  selected,
  visibleTargets,
  color,
}: Pick<
  ProjectPanelProps,
  "targets" | "selected" | "visibleTargets" | "color"
>) {
  const start = Math.max(
    0,
    Math.min(selected, targets.length - visibleTargets),
  );
  return (
    <Box flexDirection="column" marginY={1}>
      {targets.slice(start, start + visibleTargets).map((item) => {
        const current = item === targets[selected];
        return (
          <TonedText
            key={item.projectRoot}
            bold={current}
            tone={current ? "yellow" : "primary"}
            color={color}
          >
            {focusMarker(current)}{" "}
            {item.projectRoot === "." ? "Repository root" : item.projectRoot}
            {item.hasPrettier ? "  · Prettier detected" : ""}
          </TonedText>
        );
      })}
    </Box>
  );
}

function InstallError({ message }: { readonly message: string }) {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>Could not prepare this project</Text>
      <Text>{message}</Text>
    </Box>
  );
}

export function ProjectPanel({ width, ...props }: ProjectPanelProps) {
  const { targets, selected, busy, error, color } = props;
  return (
    <BrandedCommandPanel title="PROJECT FOLDER" width={width} color={color}>
      <Box flexDirection="column" paddingX={2} paddingY={1}>
        <Text>Choose the project folder for Zedbee.</Text>
        <TonedText tone="secondary" color={color}>
          Zedbee will be installed in the selected project.
        </TonedText>
        <TargetList {...props} />
        {busy ? (
          <Box marginTop={1}>
            <TonedText tone="yellow" color={color}>
              Preparing {targets[selected]!.projectRoot}...
            </TonedText>
          </Box>
        ) : null}
        {error === undefined ? null : <InstallError message={error} />}
        {busy ? null : (
          <Box marginTop={1} flexDirection="column">
            <InitActionButton label="CONTINUE" focused={false} color={color} />
          </Box>
        )}
        <Box marginTop={1}>
          <TonedText tone="secondary" color={color}>
            {busy
              ? "Esc Cancel"
              : "↑ ↓ Select folder · Enter Continue · Esc Cancel"}
          </TonedText>
        </Box>
      </Box>
    </BrandedCommandPanel>
  );
}
