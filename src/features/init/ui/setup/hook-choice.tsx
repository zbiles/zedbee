import type { ReactNode } from "react";
import { Box, Text } from "ink";
import type {
  InitHookChoice,
  ResolvedHookChoice,
} from "../../../hooks/index.js";
import type { InitProposal } from "../../domain/types.js";
import { focusMarker, yesNoChoice } from "../../../../shared/ui/choice-row.js";
import { TonedText } from "../../../../shared/ui/toned-text.js";
import {
  HOOK_OWNER_FOCUS_INDEX,
  INSTALL_HOOK_FOCUS_INDEX,
  WORKTREE_HOOK_FOCUS_INDEX,
} from "../../state/focus.js";
import type { SetupSectionProps } from "../../state/setup/section-props.js";

const HOOK_METHODS: Readonly<Record<ResolvedHookChoice, string>> = {
  none: "None",
  raw: "Git hooks",
  custom: "Existing tracked hook",
  husky: "Husky",
  lefthook: "Lefthook",
  "simple-git-hooks": "simple-git-hooks",
};

const RECOMMENDED_YES = "Yes (Recommended)";

interface HookChoiceProps extends SetupSectionProps {
  readonly lastHookSelection: InitHookChoice;
  readonly lastRepositorySelection: InitHookChoice;
}

function InstallQuestion({
  proposal,
  focus,
  activeTargetRef,
  color,
}: SetupSectionProps) {
  const focused = focus === INSTALL_HOOK_FOCUS_INDEX;
  const installsHook = proposal.hook !== "none";
  const optional = proposal.hookChoices !== undefined;
  const fixedAnswer = installsHook ? "Yes" : "No";
  return (
    <Box flexDirection="column" ref={focused ? activeTargetRef : undefined}>
      <Box>
        {optional ? (
          <Box width={2} flexShrink={0}>
            <Text>{focusMarker(focused)}</Text>
          </Box>
        ) : null}
        <TonedText tone="secondary" color={color}>
          Install pre-commit and pre-merge-commit hooks?
        </TonedText>
      </Box>
      <Box paddingLeft={optional ? 2 : 0}>
        <TonedText tone="primary" color={color}>
          {optional ? yesNoChoice(installsHook) : fixedAnswer}
        </TonedText>
      </Box>
    </Box>
  );
}

/** A question that only matters after an earlier answer; muted until then. */
function FollowUpQuestion({
  question,
  answer,
  enabled,
  focused,
  activeTargetRef,
  color,
  children,
}: Pick<SetupSectionProps, "activeTargetRef" | "color"> & {
  readonly question: string;
  readonly answer: string;
  readonly enabled: boolean;
  readonly focused: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <Box
      flexDirection="column"
      ref={focused ? activeTargetRef : undefined}
      marginTop={1}
    >
      <TonedText tone={enabled ? "secondary" : "muted"} color={color}>
        {focusMarker(focused)} {question}
      </TonedText>
      <Box paddingLeft={2}>
        <TonedText tone={enabled ? "primary" : "muted"} color={color}>
          {answer}
        </TonedText>
      </Box>
      {children}
    </Box>
  );
}

function WorktreeQuestion({
  proposal,
  selection,
  lastRepositorySelection,
  focus,
  activeTargetRef,
  color,
}: Omit<HookChoiceProps, "lastHookSelection"> & {
  readonly selection: InitHookChoice | undefined;
}) {
  const canChoose = proposal.hookChoices?.includes("repository") === true;
  const installsHook = proposal.hook !== "none";
  const repositorySelected =
    selection === "tracked" || selection === "repository";
  const enabled = installsHook && repositorySelected;
  const worktree = repositorySelected ? selection : lastRepositorySelection;
  const fixedAnswer = repositorySelected ? "Yes" : "—";
  return (
    <FollowUpQuestion
      question="Install support for worktrees?"
      answer={
        canChoose
          ? yesNoChoice(worktree === "tracked", RECOMMENDED_YES)
          : fixedAnswer
      }
      enabled={enabled}
      focused={enabled && canChoose && focus === WORKTREE_HOOK_FOCUS_INDEX}
      activeTargetRef={activeTargetRef}
      color={color}
    >
      {installsHook &&
      selection === "repository" &&
      proposal.hookActivation.runtimeTracking === "tracked" ? (
        <Box paddingLeft={2}>
          <TonedText tone="secondary" color={color}>
            Existing tracked hook setup is preserved.
          </TonedText>
        </Box>
      ) : null}
    </FollowUpQuestion>
  );
}

/** Who owns the hook files, then whether every worktree gets them. */
function OwnershipQuestions({
  lastHookSelection,
  ...worktreeProps
}: HookChoiceProps) {
  const { proposal, focus, activeTargetRef, color } = worktreeProps;
  const installsHook = proposal.hook !== "none";
  const selection = installsHook ? proposal.hookSelection : lastHookSelection;
  const location =
    selection === "raw"
      ? "(Uses Git's local hooks directory, normally .git/hooks/.)"
      : "(Writes to .husky/, which Git may already track.)";
  return (
    <>
      <FollowUpQuestion
        question={`Keep these hooks in version control? ${location}`}
        answer={yesNoChoice(
          selection === "tracked" || selection === "repository",
          RECOMMENDED_YES,
        )}
        enabled={installsHook}
        focused={installsHook && focus === HOOK_OWNER_FOCUS_INDEX}
        activeTargetRef={activeTargetRef}
        color={color}
      />
      <WorktreeQuestion {...worktreeProps} selection={selection} />
    </>
  );
}

function fixedMethodText({ hook, hookSelection }: InitProposal): string {
  if (hookSelection === "tracked")
    return "Tracked hooks and worktree support selected.";
  return hook === "raw"
    ? "Local — this checkout only"
    : "Reuse the existing hook integration.";
}

/** How the hook installs when there is no ownership to choose. */
function FixedMethod({
  proposal,
  color,
}: Pick<SetupSectionProps, "proposal" | "color">) {
  if (proposal.hook === "none") return null;
  if (proposal.hookChoices === undefined) {
    return (
      <TonedText tone="secondary" color={color}>
        Method: {HOOK_METHODS[proposal.hook]}
      </TonedText>
    );
  }
  return (
    <Box paddingLeft={2}>
      <TonedText tone="secondary" color={color}>
        {fixedMethodText(proposal)}
      </TonedText>
    </Box>
  );
}

function canChooseOwner({ hookChoices }: InitProposal): boolean {
  return (
    hookChoices?.includes("tracked") === true &&
    (hookChoices.includes("raw") || hookChoices.includes("husky"))
  );
}

export function HookChoice(props: HookChoiceProps) {
  const { proposal, focus, activeTargetRef, color } = props;
  return (
    <>
      <InstallQuestion
        proposal={proposal}
        focus={focus}
        activeTargetRef={activeTargetRef}
        color={color}
      />
      {canChooseOwner(proposal) ? (
        <OwnershipQuestions {...props} />
      ) : (
        <FixedMethod proposal={proposal} color={color} />
      )}
    </>
  );
}
