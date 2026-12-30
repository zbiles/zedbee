import { Box, Text } from "ink";
import { choiceMark, focusMarker } from "../../../../shared/ui/choice-row.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import {
  formattingScopeFocusIndex,
  hasFormattingScope,
} from "../../state/focus.js";
import type { SetupSectionProps } from "../../state/setup/section-props.js";

export function FormattingScopeChoice({
  proposal,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps) {
  if (!hasFormattingScope(proposal)) return null;
  const { formattingScope, formattingScopeRoots } = proposal;
  const focused = focus === formattingScopeFocusIndex(proposal);
  return (
    <Box
      flexDirection="column"
      paddingX={2}
      marginTop={1}
      ref={focused ? activeTargetRef : undefined}
    >
      <TonedText tone="secondary" color={color}>
        {focusMarker(focused)} Formatting scope
      </TonedText>
      <Box paddingLeft={2} flexDirection="column">
        <Text>
          {choiceMark(formattingScope === "projects")} Detected project folders:{" "}
          {formattingScopeRoots?.join(", ")}
        </Text>
        <Text>
          {choiceMark(formattingScope === "repository")} Whole repository
          (includes docs and other folders).
        </Text>
      </Box>
    </Box>
  );
}
