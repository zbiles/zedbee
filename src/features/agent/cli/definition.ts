import { Argument } from "commander";
import {
  defineCommand,
  type CommandGroup,
} from "../../../shared/command/command-definition.js";
import type { CommandContext } from "../../../shared/command/command-context.js";
import { yesFlag } from "../../../shared/command/flags.js";
import type { AgentCommandOptions } from "./command.js";
import type { SkillAgent } from "../data/skill-installation.js";

type ExecuteAgentCommand = typeof import("./command.js").executeAgentCommand;

export function agentCommands(
  executeAgentCommand?: ExecuteAgentCommand,
): CommandGroup {
  const execute = async (
    options: Omit<AgentCommandOptions, "cwd">,
    { cwd, io }: CommandContext,
  ) =>
    (executeAgentCommand ?? (await import("./command.js")).executeAgentCommand)(
      { cwd, ...options },
      io,
    );
  return {
    name: "agent",
    description: "give a coding agent the scan, repair, and verify workflow",
    commands: [
      defineCommand({
        name: "show",
        description: "print the workflow",
        options: [],
        updateNotice: false,
        run: (_options, context) => execute({ yes: false }, context),
      }),
      defineCommand<{ readonly yes: boolean }>({
        name: "install",
        description: "preview or install the workflow as a repository skill",
        argument: new Argument("<agent>", "coding agent").choices([
          "codex",
          "claude",
        ]),
        options: [
          yesFlag("install the skill without overwriting an existing file"),
        ],
        updateNotice: false,
        run: ({ yes }, context, agent) =>
          execute({ install: agent as SkillAgent, yes }, context),
      }),
    ],
  };
}
