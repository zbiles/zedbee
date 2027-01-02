import { defined } from "#src/shared/defined.js";
import { hookFile } from "#src/features/hooks/data/hook-files.js";
import {
  TRACKED_HUSKY_STAGING,
  TRACKED_HUSKY_STAGING_COMMANDS,
  TRACKED_HUSKY_STAGING_INTRO,
} from "../install.js";
import { customGitHookPath } from "#src/features/hooks/data/managers/custom-hook-path.js";
import { readHuskyHook } from "../managers/husky-state.js";
import { SCAN_HOOK_NAMES } from "#src/features/hooks/contract/scan-hook-names.js";
import type { InitHookActivation } from "#src/features/hooks/contract/types.js";
import { activeDirectly } from "./integration.js";

export async function huskyActivation(
  root: string,
): Promise<InitHookActivation> {
  try {
    const active = await Promise.all(
      SCAN_HOOK_NAMES.map(async (name) => {
        const path = await customGitHookPath(root, name);
        if (path === undefined) return false;
        const state = await readHuskyHook(root, path, name);
        // A direct path for a new hook becomes executable when applied.
        return (
          state?.reachable === true ||
          (state?.dispatcher === false &&
            state.source === undefined &&
            (await hookFile(root, `.husky/${name}`)) === undefined)
        );
      }),
    );
    if (active.every(Boolean)) return activeDirectly("husky");
  } catch {
    /* Configuration alone does not establish activation. */
  }
  return Object.freeze({
    status: "pending",
    message:
      "The tracked pre-commit and pre-merge-commit hooks are configured, but both Git dispatchers are not active.",
    remediation:
      "After reviewing the project tooling, run its existing hook installation command to activate both hooks.",
  });
}

export function ordinaryHuskyActivation(
  activation: InitHookActivation,
  policy: "untracked" | "partial" | "tracked",
  notices: readonly string[],
  cli: string,
): InitHookActivation {
  const advice =
    policy === "tracked"
      ? ""
      : (policy === "partial"
          ? " The Husky runtime is partially tracked; ordinary refresh preserves it."
          : "") +
        ` In a fresh checkout, Git can accept commits without running Swarm if Husky's ignored dispatcher is missing. Run the repository's normal Husky setup in each fresh checkout. Where supported, run ${cli} init --hook tracked, review and commit the indicated stock runtime and hook files, then bring that commit into each worktree.`;
  return {
    ...activation,
    runtimeTracking: policy === "untracked" ? "ordinary" : policy,
    message: [`${activation.message}${advice}`, ...notices].join(" "),
    interactiveMessage: [
      ...(activation.status === "active" ? [] : [activation.message]),
      ...(policy === "tracked"
        ? []
        : [
            `Fresh worktrees need Husky setup. To track the runtime, run ${cli} init --hook tracked.`,
          ]),
      ...notices,
    ].join(" "),
  };
}

export function trackedHuskyActivation(
  activation: InitHookActivation,
  settled: boolean,
  stageRuntime: boolean,
  notices: readonly string[],
): InitHookActivation {
  const message = [
    settled
      ? "The proposed tracked hooks activate in this checkout."
      : activation.message,
    ...notices,
  ].join(" ");
  if (settled)
    return {
      status: "active",
      runtimeTracking: "tracked",
      worktreeSupport: true,
      notices,
      message,
      ...(stageRuntime
        ? {
            remediation: TRACKED_HUSKY_STAGING,
            stagingDetails: {
              intro: TRACKED_HUSKY_STAGING_INTRO,
              commands: TRACKED_HUSKY_STAGING_COMMANDS,
              prepareScript: false,
            },
          }
        : {}),
    };
  return {
    status: activation.status,
    runtimeTracking: "tracked",
    message,
    ...defined({ remediation: activation.remediation }),
    ...(stageRuntime
      ? {
          staging: TRACKED_HUSKY_STAGING,
          stagingDetails: {
            intro: TRACKED_HUSKY_STAGING_INTRO,
            commands: TRACKED_HUSKY_STAGING_COMMANDS,
            prepareScript: false,
          },
        }
      : {}),
  };
}
