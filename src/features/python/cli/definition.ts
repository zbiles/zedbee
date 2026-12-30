import {
  defineCommand,
  type CommandGroup,
} from "../../../shared/command/command-definition.js";

export const pythonCommands: CommandGroup = {
  name: "python",
  description: "manage optional Python checks for this project",
  commands: [
    defineCommand({
      name: "install",
      description:
        "enable Python checks for the current project; later scans work offline",
      options: [],
      updateNotice: true,
      async run(_options, { cwd, io }) {
        try {
          const { installPythonRuntime } =
            await import("../../../checks/python/installation.js");
          await installPythonRuntime(cwd);
        } catch (error) {
          io.writeStderr(
            `Could not install Python checks: ${error instanceof Error ? error.message : String(error)}\n`,
          );
          return 2;
        }
        io.writeStdout(
          "Python checks are enabled for this project. Later scans work offline.\n",
        );
        return 0;
      },
    }),
  ],
};
