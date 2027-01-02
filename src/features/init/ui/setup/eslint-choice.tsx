import { Box, Text } from "ink";
import {
  PROJECT_ESLINT_DISCLOSURE,
  PROJECT_ESLINT_EXECUTION_DISCLOSURE,
  PROJECT_ESLINT_MESSAGES_DISCLOSURE,
} from "#src/features/init/domain/eslint-setup.js";
import type { InitProposal } from "#src/features/init/contract/types.js";
import { choiceMark } from "#src/shared/ui/choice-row.js";

function EslintConflicts({
  conflicts,
}: {
  readonly conflicts: readonly string[];
}) {
  if (conflicts.length === 0) return null;
  return (
    <>
      {conflicts.map((message) => (
        <Text key={message}>Configuration conflict: {message}</Text>
      ))}
      <Text>
        Resolve these conflicts before applying setup; existing settings are
        preserved.
      </Text>
    </>
  );
}

/** What running the project's own ESLint means, and what it needs. */
function ProjectEslintDetails({
  proposal,
}: {
  readonly proposal: InitProposal;
}) {
  const fullMessages = proposal.projectEslintMessages === "full";
  return (
    <>
      <Text>{PROJECT_ESLINT_DISCLOSURE}</Text>
      <Text>{PROJECT_ESLINT_EXECUTION_DISCLOSURE}</Text>
      <Text>
        {choiceMark(proposal.projectEslintTrustConfirmed === true)} Trust
        project ESLint execution · X toggles
      </Text>
      <Text>{PROJECT_ESLINT_MESSAGES_DISCLOSURE}</Text>
      <Text>
        {choiceMark(fullMessages)} Allow full local diagnostic messages · M
        toggles
      </Text>
      <Text>
        {fullMessages ? "Full messages selected." : "Messages stay redacted."}
      </Text>
      <EslintConflicts conflicts={proposal.eslintConflicts ?? []} />
    </>
  );
}

export function EslintChoice({
  proposal,
}: {
  readonly proposal: InitProposal;
}) {
  const projectEngine = proposal.eslintEngine === "project";
  return (
    <Box flexDirection="column" paddingX={2}>
      <Text bold>ESLint · L changes engine</Text>
      <Text>
        {choiceMark(!projectEngine)} Use Zedbee's built-in ESLint — default
      </Text>
      <Text>
        {choiceMark(projectEngine)} Use my project's ESLint — experimental
      </Text>
      {projectEngine ? (
        <ProjectEslintDetails proposal={proposal} />
      ) : (
        <Text>Bundled rules and current scan optimizations.</Text>
      )}
    </Box>
  );
}
