import { checkPlugin, preparePlugin } from "./plugin/plugin-package.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(
  async () => {
    const [operation, output, ...extra] = process.argv.slice(2);
    if (
      extra.length ||
      (operation === "--pack" ? !output : output !== undefined) ||
      !["--check", "--write", "--pack"].includes(operation)
    )
      throw new Error(
        "Use --check, --write, or --pack <existing-output-directory>.",
      );
    if (operation === "--pack") {
      console.log(JSON.stringify(await preparePlugin(output)));
      return;
    }
    await checkPlugin(undefined, { write: operation === "--write" });
    console.log("Swarm plugin metadata and package files are valid.");
  },
  { failureExitCode: 2 },
);
