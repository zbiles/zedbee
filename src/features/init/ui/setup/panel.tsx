import { Box, Text } from "ink";
import type { InitProposal } from "#src/features/init/contract/types.js";
import {
  BrandedCommandPanel,
  BrandedCommandPanelRule,
} from "#src/shared/ui/branded-command-frame.js";
import { KeyHints } from "#src/shared/ui/key-hints.js";
import { TonedText } from "#src/shared/ui/toned-text.js";
import { InitActionButton } from "../action-button.js";
import { reviewFocusIndex } from "#src/features/init/state/focus.js";
import type { InitChoices, InitForm } from "#src/features/init/state/form.js";
import { CheckChoices } from "./check-choices.js";
import { EslintChoice } from "./eslint-choice.js";
import { FormattingChoice } from "./formatting-choice.js";
import { FormattingScopeChoice } from "./formatting-scope-choice.js";
import { HookActivation } from "./hook-activation.js";
import { HookChoice } from "./hook-choice.js";
import { NetworkDisclosures } from "./network-disclosures.js";
import { ProfileChoice } from "./profile-choice.js";
import type { SetupSectionProps } from "#src/features/init/state/setup/section-props.js";
import { TelemetryChoice } from "./telemetry-choice.js";
import { VulnerabilityOutageChoice } from "./vulnerability-outage-choice.js";
import { WorkflowChoice } from "./workflow-choice.js";

interface SetupPanelProps extends Omit<SetupSectionProps, "focus"> {
  readonly form: InitForm;
  readonly choices: InitChoices;
  readonly detection: InitProposal["formattingDetection"];
  readonly canEvaluateExecutable: boolean;
  readonly width: number;
}

function SetupSummary({
  form,
  ...section
}: SetupSectionProps & { readonly form: InitForm }) {
  const { proposal, focus, activeTargetRef, color } = section;
  return (
    <Box flexDirection="column" paddingX={2}>
      <ProfileChoice
        baseProfile={form.baseProfile}
        customized={form.customized}
        focus={focus}
        activeTargetRef={activeTargetRef}
        color={color}
      />
      <Text> </Text>
      <HookChoice
        {...section}
        lastHookSelection={form.lastHookSelection}
        lastRepositorySelection={form.lastRepositorySelection}
      />
      <HookActivation proposal={proposal} color={color} />
      <Box paddingLeft={2}>
        <TonedText tone="secondary" color={color}>
          Detected: {proposal.detectedEnvironments.join(", ") || "none"}
        </TonedText>
      </Box>
    </Box>
  );
}

function SetupActions({
  proposal,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps) {
  return (
    <>
      <Text> </Text>
      <InitActionButton
        label="REVIEW CHANGES"
        focused={focus === reviewFocusIndex(proposal)}
        activeTargetRef={activeTargetRef}
        color={color}
      />
      <Text> </Text>
      <KeyHints color={color}>
        ↑↓ Move · ←→ Change profile/choice · Space Select · Enter Review · Esc
        Cancel
      </KeyHints>
      <Text> </Text>
    </>
  );
}

export function SetupPanel({
  proposal,
  form,
  choices,
  detection,
  canEvaluateExecutable,
  width,
  activeTargetRef,
  color,
}: SetupPanelProps) {
  const section = { proposal, focus: form.focus, activeTargetRef, color };
  const rule = <BrandedCommandPanelRule width={width} color={color} />;
  return (
    <BrandedCommandPanel title="SETUP" width={width} color={color}>
      <SetupSummary {...section} form={form} />
      {rule}
      <CheckChoices {...section} selected={form.selected} />
      {rule}
      <EslintChoice proposal={proposal} />
      <NetworkDisclosures proposal={proposal} width={width} color={color} />
      {proposal.vulnerabilityScanningAvailable ? (
        <>
          {rule}
          <VulnerabilityOutageChoice {...section} value={form.osvUnavailable} />
        </>
      ) : null}
      {rule}
      <FormattingChoice
        {...section}
        value={choices.effectiveFormatting}
        detection={detection}
        trustConfirmed={form.projectTrust}
        canEvaluate={canEvaluateExecutable}
        evaluated={form.evaluatedImport !== undefined}
      />
      <FormattingScopeChoice {...section} />
      {proposal.workflowAvailable === true ||
      proposal.workflowMessage !== undefined ? (
        <>
          {rule}
          <WorkflowChoice {...section} />
        </>
      ) : null}
      {rule}
      <TelemetryChoice {...section} />
      <SetupActions {...section} />
    </BrandedCommandPanel>
  );
}
