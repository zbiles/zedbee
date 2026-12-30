import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** True when Node was started with this module, rather than importing it. */
export function isEntryPoint(moduleUrl) {
  const started = process.argv[1];
  if (!started) return false;
  try {
    return pathToFileURL(realpathSync(started)).href === moduleUrl;
  } catch {
    return false;
  }
}

/** Run a command's main function and report a failure as one plain message. */
export async function runCommandLine(main, { failureExitCode = 1 } = {}) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = failureExitCode;
  }
}
