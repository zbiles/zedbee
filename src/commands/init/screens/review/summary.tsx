import { Box, Text } from "ink";
import type { InitProposal } from "../../../../setup/types.js";
import { TonedText } from "../../../../terminal/toned-text.js";

function scopeText({
  formattingScope,
  formattingScopeRoots,
}: InitProposal): string {
  const projects =
    formattingScope === "projects" ? formattingScopeRoots?.join(", ") : "";
  return projects || "whole repository";
}

function SelectedSettings({ proposal }: { readonly proposal: InitProposal }) {
  return (
    <>
      <Text>
        ESLint:{" "}
        {proposal.eslintEngine === "project"
          ? "project (experimental)"
          : "built-in"}
        ; project messages: {proposal.projectEslintMessages ?? "redacted"}
      </Text>
      <Text>
        Managed messages: {proposal.diagnosticMessages ?? "contextual"}. Local
        contextual reports can contain source names. Use init
        --diagnostic-messages source-free for source-free messages and no source
        excerpts.
      </Text>
      <Text>Formatting scope: {scopeText(proposal)}</Text>
      {proposal.workflowAvailable === true ? (
        <Text>
          GitHub pull-request workflow:{" "}
          {proposal.workflow === "github" ? "add" : "none"}
        </Text>
      ) : null}
    </>
  );
}

/** The extra files teammates need before hooks work in their worktrees. */
function WorktreeSharing({
  proposal,
  color,
}: {
  readonly proposal: InitProposal;
  readonly color: boolean;
}) {
  const details = proposal.hookActivation.stagingDetails;
  if (details === undefined) return null;
  return (
    <Box flexDirection="column" marginTop={1}>
      <TonedText bold tone="warning" color={color}>
        Share worktree support
      </TonedText>
      <TonedText tone="primary" color={color}>
        {details.intro}
      </TonedText>
      {details.commands.map((command) => (
        <TonedText key={command} bold tone="warning" color={color}>
          {command}
        </TonedText>
      ))}
      {details.prepareScript ? (
        <TonedText tone="primary" color={color}>
          Commit the prepare script in package.json too. Teammates activate
          hooks during normal dependency installation.
        </TonedText>
      ) : null}
    </Box>
  );
}

export function ReviewSummary({
  proposal,
  color,
}: {
  readonly proposal: InitProposal;
  readonly color: boolean;
}) {
  return (
    <Box flexDirection="column" paddingX={2}>
      <TonedText tone="secondary" color={color}>
        Review these changes before Zedbee saves them to your repository.
      </TonedText>
      <SelectedSettings proposal={proposal} />
      {proposal.workflowMessage === undefined ? null : (
        <TonedText tone="secondary" color={color}>
          {proposal.workflowMessage}
        </TonedText>
      )}
      <TonedText tone="secondary" color={color}>
        Stage the configuration and other setup files after applying; checks use
        staged configuration.
      </TonedText>
      <WorktreeSharing proposal={proposal} color={color} />
      <Text> </Text>
    </Box>
  );
}
