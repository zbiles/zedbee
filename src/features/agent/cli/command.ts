import { readFile, realpath } from "node:fs/promises";
import { resolveGitRepositoryRoot } from "../../../core/git/repository-root.js";
import {
  SkillInstallation,
  type SkillAgent,
} from "../data/skill-installation.js";
import type { CommandOutput } from "../../../shared/command/command-io.js";

export interface AgentCommandOptions {
  readonly cwd: string;
  readonly install?: SkillAgent;
  readonly yes: boolean;
}

async function readSkill(): Promise<string> {
  // The source and compiled module have the same depth in the package.
  const workflow = await readFile(
    new URL("../../../../plugins/swarm/references/scan.md", import.meta.url),
    "utf8",
  );
  // Keep the standalone skill name while sharing the plugin's maintained workflow.
  return workflow.replace(/^name: scan$/mu, "name: zedbee");
}

async function installSkill(
  options: AgentCommandOptions & { readonly install: SkillAgent },
  contents: string,
  io: CommandOutput,
): Promise<0 | 1> {
  const root = await realpath(await resolveGitRepositoryRoot(options.cwd));
  const skill = new SkillInstallation(root, options.install, contents);
  const state = await skill.inspect();
  if (state === "current") {
    io.writeStdout(
      `Zedbee agent skill is already installed at ${skill.relativePath}.\n`,
    );
    return 0;
  }
  if (state === "different") {
    io.writeStderr(
      `Existing ${skill.relativePath} was kept. It differs from this version's workflow, because it was edited or came from another version.\nTo replace it, delete that file and run zedbee agent install ${options.install} --yes.\n`,
    );
    return 1;
  }
  if (!options.yes) {
    io.writeStdout(
      `Create ${skill.relativePath}\nRun zedbee agent install ${options.install} --yes to install the workflow.\n`,
    );
    return 0;
  }
  await skill.write();
  io.writeStdout(
    `Installed ${skill.relativePath}. The Git index is unchanged.\n`,
  );
  return 0;
}

export async function executeAgentCommand(
  options: AgentCommandOptions,
  io: CommandOutput,
): Promise<0 | 1 | 2> {
  try {
    const contents = await readSkill();
    const { install } = options;
    if (install !== undefined)
      return await installSkill({ ...options, install }, contents, io);
    io.writeStdout(contents);
    return 0;
  } catch {
    io.writeStderr(
      "Zedbee could not safely prepare the agent skill. Run installation in a Git repository and check the skill destination.\n",
    );
    return 2;
  }
}
