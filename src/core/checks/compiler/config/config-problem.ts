/**
 * Why Swarm cannot use a TypeScript configuration. Fixed sentences only: a
 * diagnostic must not repeat what the file says.
 */
const CONFIG_PROBLEMS = {
  "package-extends": {
    issue: "It extends a package, and Swarm only reads files in the repository",
    fix: 'Copy the package\'s settings into a file in the repository, extend it by its path, such as "../tsconfig.base.json", then rerun the scan.',
  },
  outside: {
    issue: "It names a path that is outside the repository or not relative",
    fix: "Use relative paths that stay inside the repository, then rerun the scan.",
  },
  syntax: {
    issue: "It is not valid JSON",
    fix: "Correct the JSON in this file, then rerun the scan.",
  },
  shape: {
    issue: "One of its settings has the wrong kind of value",
    fix: "Correct the value, then rerun the scan. Running tsc --noEmit -p with this file shows which one.",
  },
  absent: {
    issue: "There is no tsconfig.json in its folder or in any folder above",
    fix: "Add a tsconfig.json that covers these TypeScript files to Git, or turn off this check for them.",
  },
  missing: {
    issue:
      "This file, or one that it extends or references, is not in the checked version",
    fix: "Add the missing file to Git or correct its path, then rerun the scan.",
  },
  rejected: {
    issue: "TypeScript does not accept its settings",
    fix: "Correct the settings, then rerun the scan. Running tsc --noEmit -p with this file shows the full error.",
  },
} as const;

export type ConfigProblem = keyof typeof CONFIG_PROBLEMS;

export function describeConfigProblem(problem: ConfigProblem): {
  readonly issue: string;
  readonly fix: string;
} {
  return CONFIG_PROBLEMS[problem];
}
