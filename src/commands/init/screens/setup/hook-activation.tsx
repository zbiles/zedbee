import { Box } from "ink";
import type { InitProposal } from "../../../../setup/types.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";

interface HookActivationProps {
  readonly proposal: InitProposal;
  readonly color: boolean;
}

const HOOK_LIMITATION_PREFIXES = [
  "Tracked setup is unavailable",
  "Repository-only setup is unavailable",
] as const;

function ActiveHookLines({ proposal, color }: HookActivationProps) {
  const { hookActivation: activation, hook, hookChoices } = proposal;
  if (activation.worktreeSupport === true) {
    return (activation.notices ?? []).map((notice) => (
      <Box key={notice} paddingLeft={2}>
        <TonedText tone="warning" color={color}>
          {notice}
        </TonedText>
      </Box>
    ));
  }
  const message = activation.interactiveMessage ?? activation.message;
  if (
    message === "" ||
    (activation.runtimeTracking === undefined && hook !== "husky")
  ) {
    return null;
  }
  return (
    <Box paddingLeft={hookChoices === undefined ? 0 : 2}>
      <TonedText tone="secondary" color={color}>
        {message}
      </TonedText>
    </Box>
  );
}

/** What is left to do before an inactive hook runs. */
function InactiveHookLines({ proposal, color }: HookActivationProps) {
  const { hookActivation: activation, hookChoices } = proposal;
  return (
    <>
      {activation.status === "pending" ? (
        <Box paddingLeft={hookChoices === undefined ? 0 : 2}>
          <TonedText tone="warning" color={color}>
            Additional activation required:{" "}
            {activation.interactiveMessage ?? activation.message}
          </TonedText>
        </Box>
      ) : null}
      {activation.remediation === undefined ? null : (
        <Box paddingLeft={2} marginY={1}>
          <TonedText tone="warning" color={color}>
            Next step: {activation.remediation}
          </TonedText>
        </Box>
      )}
    </>
  );
}

export function HookActivation({ proposal, color }: HookActivationProps) {
  return (
    <>
      {proposal.hookActivation.status === "active" ? (
        <ActiveHookLines proposal={proposal} color={color} />
      ) : (
        <InactiveHookLines proposal={proposal} color={color} />
      )}
      {proposal.limitations
        .filter((message) =>
          HOOK_LIMITATION_PREFIXES.some((prefix) => message.startsWith(prefix)),
        )
        .map((message) => (
          <TonedText key={message} tone="warning" color={color}>
            {message}
          </TonedText>
        ))}
    </>
  );
}
