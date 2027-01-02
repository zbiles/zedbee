import {
  HOOK_PATHS,
  hooksPathValue,
  trackedRuntimeChanges,
  trackedRuntimePolicy,
  validateLocalHookMigration,
  wouldStopHooksElsewhere,
} from "#src/features/hooks/index.js";
import { resolveGitRepositoryRoot } from "#src/core/git/repository-root.js";
import { Environment } from "#src/shared/settings/environment.js";
import { isGitCheckout } from "../data/git-checkout.js";
import type { InitProposal } from "../contract/types.js";

/** `zedbee/hooks` resolves here, so the whole hook surface stays public. */
export {
  TRACKED_HOOK_NAMES,
  isStockHuskyDispatcher,
  isStockHuskyHelper,
  TRACKED_HUSKY_STAGING_COMMANDS,
  TRACKED_HUSKY_STAGING_INTRO,
  TRACKED_HUSKY_STAGING,
  trackedRuntimePolicy,
  trackedRuntimeNeedsStaging,
  hasHookExecutePermission,
  type HookFile,
  readRegularHookFile,
  hookFile,
  hooksPathValue,
  trackedRuntimeChanges,
  huskyLineEndingChange,
  validateLocalHookMigration,
  TRACKED_INSTALL_SCRIPT,
} from "#src/features/hooks/index.js";

/** A refusal whose fixed message is safe to show the user. */
class TrackedHookActivationError extends Error {}

/** Installs only trusted bundled dispatcher data; never runs project scripts. */
export async function installTrackedHooks(root = process.cwd()): Promise<void> {
  if (Environment.current.inCi || Environment.current.huskyDisabled) return;
  if (!(await isGitCheckout(root))) return;
  const before = await hooksPathValue(root);
  if (before !== null && before !== HOOK_PATHS.huskyRuntime)
    throw new TrackedHookActivationError(
      "Zedbee will not replace another configured hook integration.",
    );
  if (before === null) {
    await validateLocalHookMigration(root);
    // The local hook keeps scanning here until every checkout has the files.
    if (await wouldStopHooksElsewhere(root)) return;
  }
  const runtime = await trackedRuntimeChanges(root);
  if (runtime === undefined)
    throw new TrackedHookActivationError(
      "Zedbee will not replace a customized Husky dispatcher. Use the existing hook installation command.",
    );
  const proposal: InitProposal = {
    repositoryRoot: root,
    profile: "recommended",
    hook: "husky",
    hookActivation: {
      status: "active",
      message: "The tracked hook dispatcher is installed.",
    },
    hooksPathChange: { before, after: HOOK_PATHS.huskyRuntime },
    detectedEnvironments: [],
    recommendedChecks: [],
    vulnerabilityScanningAvailable: false,
    osvUnavailable: "block",
    networkChecks: [],
    limitations: [],
    files: runtime,
  };
  const { applyInitProposal } = await import("./apply-proposal.js");
  await applyInitProposal(proposal);
}

/** From a subfolder, the checkout around it when that checkout tracks its hooks. */
async function trackedCheckoutRoot(cwd: string): Promise<string> {
  if (await isGitCheckout(cwd)) return cwd;
  const root = await resolveGitRepositoryRoot(cwd).catch(() => undefined);
  return root !== undefined &&
    (await trackedRuntimePolicy(root)) !== "untracked"
    ? root
    : cwd;
}

/** Runs tracked hook activation and reports a refusal without leaking other errors. */
export async function activateTrackedHooks(
  root: string,
  writeStderr: (value: string) => void,
): Promise<0 | 2> {
  try {
    await installTrackedHooks(await trackedCheckoutRoot(root));
    return 0;
  } catch (error) {
    const reason =
      error instanceof TrackedHookActivationError ? ` ${error.message}` : "";
    writeStderr(`Zedbee could not activate tracked hooks safely.${reason}\n`);
    return 2;
  }
}
