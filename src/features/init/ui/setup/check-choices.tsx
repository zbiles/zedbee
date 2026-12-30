import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import { Box } from "ink";
import { CHECK_IDS } from "../../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../../core/catalog/check-ids.js";
import { ChoiceRow } from "../../../../shared/ui/choice-row.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import { firstCheckFocusIndex } from "../../state/focus.js";
import { controlledByProjectEslint } from "../../state/project-eslint-checks.js";
import type { SetupSectionProps } from "../../state/setup/section-props.js";

export function CheckChoices({
  proposal,
  selected,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps & { readonly selected: ReadonlySet<CheckId> }) {
  const cursor = focus - firstCheckFocusIndex(proposal);
  const engine = proposal.eslintEngine;
  return (
    <Box flexDirection="column" paddingX={2}>
      <TonedText bold tone="primary" color={color}>
        CHECKS
      </TonedText>
      {CHECK_IDS.map((check, index) => (
        <ChoiceRow
          key={check}
          focused={index === cursor}
          selected={selected.has(check)}
          activeTargetRef={activeTargetRef}
          color={color}
        >
          {checkDefinition(check)?.setupLabel ?? check}
          {controlledByProjectEslint(check, engine)
            ? " (controlled by project ESLint)"
            : ""}
        </ChoiceRow>
      ))}
    </Box>
  );
}
