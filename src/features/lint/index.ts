/** Loads the analyzer only when a worker runs this check. */
export async function loadLintAdapter() {
  return (await import("./domain/lint-adapter.js")).lintAdapter;
}
export { findProjectEslintConfig } from "./data/project/config-file.js";
export { createProjectEslintInstallationResolver } from "./domain/project/installation.js";
export {
  hasProjectEslintTrust,
  persistProjectEslintTrust,
  revokeProjectEslintCapability,
} from "./domain/project/trust.js";
export {
  ProjectEslintFailureError,
  type ProjectEslintInstallation,
} from "./domain/project/types.js";
