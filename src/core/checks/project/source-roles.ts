/** File names every common test runner collects. */
export const TEST_FILE_PATTERN = "\\.(?:test|spec)\\.[^.]+$";
/** Folders that hold tests and the code only they use. */
export const TEST_FOLDER_PATTERN = "(^|/)(?:test|tests|__tests__|spec)(?:/|$)";

const TOOL_CONFIG =
  /^(?:[^/]+\.config|\.[^/]+rc|(?:jest|vitest)[.-]setup|vitest\.workspace)\.[cm]?[jt]sx?$/u;

/** A file at a workspace's root that a development tool loads by its name. */
export function isToolConfig(workspacePath: string): boolean {
  return TOOL_CONFIG.test(workspacePath);
}
