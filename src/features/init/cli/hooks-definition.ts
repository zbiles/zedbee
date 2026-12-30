import {
  defineCommand,
  type CommandGroup,
} from "../../../shared/command/command-definition.js";

export const hooksCommands: CommandGroup = {
  name: "hooks",
  description: "manage tracked hook activation",
  commands: [
    defineCommand({
      name: "install",
      description: "activate the reviewed tracked hooks using bundled tooling",
      options: [],
      updateNotice: true,
      async run(_options, { cwd, io }) {
        try {
          const { activateTrackedHooks } =
            await import("../domain/tracked-hooks.js");
          return await activateTrackedHooks(cwd, io.writeStderr);
        } catch {
          io.writeStderr("Zedbee could not activate tracked hooks safely.\n");
          return 2;
        }
      },
    }),
  ],
};
