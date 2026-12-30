export type {
  InitHookActivation,
  InitHookChoice,
  ResolvedHookChoice,
} from "./contract/types.js";
export {
  HookInstallationError,
  resolveHookCommand,
  resolveLocalSchemaReference,
} from "./domain/command.js";
export { detectHookIntegration } from "./domain/detect.js";
export { HOOKS_PATH_SETTING, HOOK_PATHS } from "./domain/hook-paths.js";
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
} from "./domain/install.js";
export { shellQuote } from "./domain/installed-command.js";
export type { DetectedHookIntegration } from "./domain/integrations/integration.js";
export { customGitHookPath } from "./domain/managers/custom-hook-path.js";
export { readHuskyHook } from "./domain/managers/husky-state.js";
export { hasZedbeeScanCommand } from "./domain/managers/husky.js";
export {
  hasZedbeeLefthookConfig,
  lefthookFilename,
} from "./domain/managers/lefthook.js";
export { resolveRawGitHookPath } from "./domain/managers/raw-hook-path.js";
export { hasZedbeeSimpleGitHooksConfig } from "./domain/managers/simple-git-hooks.js";
export {
  HOOK_UPDATE_TITLE,
  type HookUpdateNotice,
  hookUpdateNotice,
} from "./domain/notice-messages.js";
export { readHookData } from "./domain/read-hook-data.js";
export { hasLefthookRunCommand } from "./domain/state.js";
export { inspectHookMaintenance } from "./domain/update-notice.js";
