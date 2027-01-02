import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { mergeHookCommand, ZEDBEE_COMMAND } from "../managers/husky.js";

/** Stops setup at a file it cannot edit, and shows what to add there. */
export function commandsToAdd(reason: string): HookInstallationError {
  return new HookInstallationError(
    `${reason} Add these commands there, then rerun zedbee init:\npre-commit: ${ZEDBEE_COMMAND}\npre-merge-commit: ${mergeHookCommand(ZEDBEE_COMMAND)}\nUse --hook none to set up everything else first.`,
  );
}
