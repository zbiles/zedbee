import { hasHookExecutePermission } from "#src/features/hooks/data/hook-files.js";
import { resolveRawGitHookPath } from "#src/features/hooks/data/managers/raw-hook-path.js";
import {
  SCAN_HOOK_NAMES,
  type ScanHookName,
} from "#src/features/hooks/contract/scan-hook-names.js";
import type { InitHookActivation } from "#src/features/hooks/contract/types.js";
import { hookFileAt } from "#src/features/hooks/data/hook-files.js";

interface ManagerActivationRequest {
  readonly root: string;
  readonly manager: string;
  /** The project command that installs the manager's Git hooks. */
  readonly installCommand: string;
  /** Whether an installed Git hook runs the proposed Zedbee command. */
  invokesZedbee(source: string, hookName: ScanHookName): boolean;
}

async function isActive(
  { root, invokesZedbee }: ManagerActivationRequest,
  name: ScanHookName,
): Promise<boolean> {
  const installed = await hookFileAt(
    await resolveRawGitHookPath(root, name, false),
  );
  return (
    installed !== undefined &&
    hasHookExecutePermission(installed.mode) &&
    invokesZedbee(installed.contents, name)
  );
}

/** Whether Git already runs a manager whose configuration Zedbee edits. */
export async function managerActivation(
  request: ManagerActivationRequest,
): Promise<InitHookActivation> {
  const { manager, installCommand } = request;
  try {
    const active = await Promise.all(
      SCAN_HOOK_NAMES.map((name) => isActive(request, name)),
    );
    if (active.every(Boolean)) {
      return Object.freeze({
        status: "active",
        message: `Both active ${manager} Git hooks invoke the proposed Zedbee commands.`,
      });
    }
  } catch {
    // A manager config can still be proposed, but activation stays explicit.
  }
  return Object.freeze({
    status: "pending",
    message: `${manager === "lefthook" ? "Lefthook" : manager} configuration will invoke Zedbee, but initialization cannot safely activate its Git hooks without running project tooling.`,
    remediation: `After reviewing the project tooling, run ${installCommand} to activate both configured hooks.`,
  });
}
