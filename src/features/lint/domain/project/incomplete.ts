import { SUPPORTED_PROJECT_ESLINT_VERSION } from "#src/core/catalog/supported-eslint-version.js";
import { CheckIncompleteError } from "#src/core/checks/failures/incomplete-error.js";
import {
  ProjectEslintFailureError,
  type ProjectEslintFailureCode,
} from "#src/features/lint/contract/project/types.js";
import { LIMITS } from "#src/shared/settings/limits.js";

const GENERAL_ADVICE =
  "Run zedbee doctor to check the configuration, installation and permission of project ESLint.";

/** What to do about the failures that have one usual fix. */
const ADVICE: Partial<Record<ProjectEslintFailureCode, string>> = {
  PROJECT_ESLINT_TRUST_REQUIRED:
    "Review the project's ESLint configuration and plugins, which run as code. Then run npx --no-install zedbee init --lint project --trust eslint. The permission is saved for this checkout only, so a new clone or a new workspace needs it again.",
  PROJECT_ESLINT_MESSAGES_TRUST_REQUIRED:
    "Run npx --no-install zedbee init --lint project --trust eslint,eslint-messages to allow full messages.",
  PROJECT_ESLINT_INSTALL_MISSING:
    "Run npm install, and check that package.json declares eslint.",
  PROJECT_ESLINT_INSTALL_INCONSISTENT:
    "Run npm install, then stage package.json and package-lock.json together.",
  PROJECT_ESLINT_VERSION_UNSUPPORTED: `Run npm install --save-dev --save-exact eslint@${SUPPORTED_PROJECT_ESLINT_VERSION}, or use Swarm's own rules with npx --no-install zedbee init --lint managed.`,
  PROJECT_ESLINT_CONFIG_UNSUPPORTED:
    "Use an eslint.config.js, .mjs or .cjs file without processors, and stage it.",
  PROJECT_ESLINT_CONFIG_INVALID:
    "Run npx eslint . to see the error. If it works there, the configuration may load a file that is not in Git, or a package that package.json does not declare.",
  PROJECT_ESLINT_TIMEOUT: `Swarm stops project ESLint after ${LIMITS.projectEslint.runMs / 1000} seconds. Run npx eslint . --stats to find slow rules, and ignore generated files in the configuration.`,
};

/**
 * The earlier version of the code is linted with the packages installed now,
 * so its configuration stops working when a commit removes a plugin.
 */
export class EarlierConfigurationError extends ProjectEslintFailureError {
  constructor() {
    super("PROJECT_ESLINT_CONFIG_INVALID");
    this.message =
      "The ESLint configuration from before this change could not run with the packages installed now, so old problems cannot be told from new ones.";
  }
}

const EARLIER_CONFIGURATION_ADVICE =
  "This happens when a change removes an ESLint plugin or upgrades it. Change the ESLint configuration first, while the old packages are still installed, and change the packages in a later commit. When comparing with another branch, merge the first change before making the second.";

function adviceFor(error: ProjectEslintFailureError): string {
  return error instanceof EarlierConfigurationError
    ? EARLIER_CONFIGURATION_ADVICE
    : (ADVICE[error.code] ?? GENERAL_ADVICE);
}

export function projectEslintIncomplete(error: unknown): CheckIncompleteError {
  return new CheckIncompleteError(
    error instanceof ProjectEslintFailureError
      ? {
          code: error.code,
          message: error.message,
          remediation: adviceFor(error),
        }
      : {
          code: "PROJECT_ESLINT_ANALYSIS_FAILED",
          message:
            "Project ESLint could not complete analysis of the captured configuration and source.",
          remediation: GENERAL_ADVICE,
        },
  );
}
