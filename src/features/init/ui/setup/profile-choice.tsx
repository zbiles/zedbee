import { Box } from "ink";
import {
  PROFILE_IDS,
  type ProfileId,
} from "#src/core/configuration/profile-ids.js";
import { focusMarker } from "#src/shared/ui/choice-row.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import { PROFILE_FOCUS_INDEX } from "#src/features/init/state/focus.js";
import type { SetupSectionProps } from "#src/features/init/state/setup/section-props.js";

const PROFILE_EXPLANATIONS = {
  fast: "Fast local checks for tight feedback loops.",
  recommended: "Balanced local checks including types and secrets.",
  thorough: "Every applicable check, including project and network analysis.",
} as const;

export function ProfileChoice({
  baseProfile,
  customized,
  focus,
  activeTargetRef,
  color,
}: Omit<SetupSectionProps, "proposal"> & {
  readonly baseProfile: ProfileId;
  readonly customized: boolean;
}) {
  const focused = focus === PROFILE_FOCUS_INDEX;
  return (
    <>
      <Box ref={focused ? activeTargetRef : undefined}>
        <TonedText tone="yellow" color={color}>
          {focusMarker(focused)}{" "}
        </TonedText>
        <TonedText tone="secondary" color={color}>
          Profile:{" "}
        </TonedText>
        {PROFILE_IDS.map((option, index) => {
          const selected = !customized && option === baseProfile;
          return (
            <TonedText
              key={option}
              bold={selected}
              tone={selected ? "primary" : "secondary"}
              color={color}
            >
              {index === 0 ? " " : "  "}
              {option}
            </TonedText>
          );
        })}
        {customized ? (
          <TonedText bold tone="primary" color={color}>
            {"  "}custom
          </TonedText>
        ) : null}
      </Box>
      <Box paddingLeft={2}>
        <TonedText tone="secondary" color={color}>
          {customized
            ? `Custom checks based on the ${baseProfile} profile.`
            : PROFILE_EXPLANATIONS[baseProfile]}
        </TonedText>
      </Box>
    </>
  );
}
