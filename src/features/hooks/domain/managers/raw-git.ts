import { HOOK_PATHS } from "#src/features/hooks/contract/hook-paths.js";
import type { ScanHookName } from "#src/features/hooks/contract/scan-hook-names.js";
import { HookInstallationError } from "#src/features/hooks/contract/installation-error.js";
import { updateHuskyHook } from "./husky.js";

export function updateRawGitHook(
  before: string | null | undefined,
  command?: string,
  hookName: ScanHookName = "pre-commit",
  preCommitPath: string = HOOK_PATHS.gitPreCommit,
): string {
  const firstLine = before?.split("\n", 1)[0] ?? "";
  if (
    firstLine.startsWith("#!") &&
    !/^#!\s*(?:\/\S*\/)?(?:sh|bash|dash|ksh|zsh)(?:\s|$)|^#!\s*\/usr\/bin\/env\s+(?:sh|bash|dash|ksh|zsh)(?:\s|$)/u.test(
      firstLine,
    )
  ) {
    throw new HookInstallationError(
      "Zedbee cannot safely edit a non-shell Git hook. Run zedbee scan from that hook yourself, and use --hook none to set up everything else.",
    );
  }
  return updateHuskyHook(before, command, hookName, preCommitPath);
}
