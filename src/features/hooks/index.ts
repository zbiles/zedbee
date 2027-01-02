export type {
  InitHookActivation,
  InitHookChoice,
  ResolvedHookChoice,
} from "./contract/types.js";
export {
  resolveHookCommand,
  resolveLocalSchemaReference,
} from "./domain/command.js";
export { detectHookIntegration } from "./domain/detect.js";
export {
  HOOKS_PATH_SETTING,
  HOOK_PATHS,
  LEFTHOOK_YAML_FILES,
} from "./contract/hook-paths.js";
export {
  TRACKED_HOOK_NAMES,
  isStockHuskyDispatcher,
  isStockHuskyHelper,
  TRACKED_HUSKY_STAGING_COMMANDS,
  TRACKED_HUSKY_STAGING_INTRO,
  TRACKED_HUSKY_STAGING,
  trackedRuntimePolicy,
  trackedRuntimeNeedsStaging,
  trackedRuntimeChanges,
  huskyLineEndingChange,
  validateLocalHookMigration,
  TRACKED_INSTALL_SCRIPT,
} from "./domain/install.js";
export {
  hasHookExecutePermission,
  type HookFile,
  readRegularHookFile,
  hookFile,
} from "./data/hook-files.js";
export { hooksPathValue } from "./data/git-hook-state.js";
export type { DetectedHookIntegration } from "./domain/integrations/integration.js";
export { customHookScriptPath } from "./data/managers/custom-hook-path.js";
export { resolveRawGitHookPath } from "./data/managers/raw-hook-path.js";
export {
  HOOK_UPDATE_TITLE,
  type HookUpdateNotice,
  hookUpdateNotice,
} from "./domain/notice-messages.js";
export { inspectHookMaintenance } from "./domain/update-notice.js";
export { inspectHookState } from "./domain/hook-state.js";
export { wouldStopHooksElsewhere } from "./data/other-checkouts.js";
export { HookInstallationError } from "./contract/installation-error.js";
