import { join } from "node:path";
import {
  delegatesToPreCommit,
  hasZedbeeScanCommand,
  managedUpdateReason,
} from "../managers/husky.js";
import { readHuskyHook } from "../managers/husky-state.js";
import { SCAN_HOOK_NAMES } from "#src/features/hooks/contract/scan-hook-names.js";
import type { DetectedHookIntegration, HookCommands } from "./integration.js";

async function sharedHooksCurrent(
  owner: string,
  preCommitCommand: string,
): Promise<boolean> {
  const states = await Promise.all(
    SCAN_HOOK_NAMES.map((name) =>
      readHuskyHook(owner, join(owner, ".husky", "_", name), name),
    ),
  );
  return states.every((state, index) => {
    const name = SCAN_HOOK_NAMES[index]!;
    return (
      state?.reachable === true &&
      state.source !== undefined &&
      (hasZedbeeScanCommand(state.source, name) ||
        (name === "pre-merge-commit" &&
          delegatesToPreCommit(state.source) &&
          hasZedbeeScanCommand(states[0]?.source ?? "", "pre-commit"))) &&
      managedUpdateReason(state.source, preCommitCommand, name) === undefined
    );
  });
}

/** Reports the main checkout's hooks; a worktree never edits them. */
export async function sharedHuskyIntegration(
  owner: string,
  commands: HookCommands,
): Promise<DetectedHookIntegration> {
  const active = await sharedHooksCurrent(owner, commands["pre-commit"]);
  return Object.freeze({
    hook: "husky" as const,
    activation: Object.freeze({
      status: active ? ("active" as const) : ("pending" as const),
      message: active
        ? "Git uses the main checkout's Husky hooks, which are active and current; this worktree's copies are not used."
        : "Git selects the main checkout's Husky dispatcher path; this worktree's hook copies are not used. The shared hooks could not be confirmed active and current.",
      ...(active
        ? {}
        : {
            remediation:
              "Inspect the shared dispatcher and run zedbee init in the main checkout to review its hooks.",
          }),
    }),
  });
}
