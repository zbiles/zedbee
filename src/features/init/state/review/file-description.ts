import { CONFIG_FILENAME } from "#src/core/configuration/selection-path.js";
import { GITHUB_WORKFLOW_PATH } from "#src/features/init/data/github-workflow.js";
import { HOOK_PATHS, LEFTHOOK_YAML_FILES } from "#src/features/hooks/index.js";
import type { InitFileChange } from "#src/shared/file-change.js";

const LEFTHOOK_DESCRIPTION =
  "the Lefthook configuration so Zedbee runs before commits and automatic merge commits.";

/** What each setup file is for, completing "Create …" or "Update …". */
const FILE_DESCRIPTIONS: ReadonlyMap<string, string> = new Map([
  [
    CONFIG_FILENAME,
    "Zedbee's repository configuration with the selected profile, checks, and reporting settings.",
  ],
  [
    GITHUB_WORKFLOW_PATH,
    "the GitHub pull-request workflow to run Zedbee scans and upload their reports.",
  ],
  [
    HOOK_PATHS.gitPreCommit,
    "the Git pre-commit hook so Zedbee runs before each commit.",
  ],
  [
    HOOK_PATHS.gitPreMergeCommit,
    "the Git pre-merge-commit hook so Zedbee checks changes from every parent before an automatic merge commit.",
  ],
  [
    HOOK_PATHS.huskyAttributes,
    "Git attributes that keep the hook scripts at LF line endings in each worktree.",
  ],
  [
    HOOK_PATHS.huskyPreMergeCommit,
    "the tracked pre-merge-commit hook so Zedbee checks changes from every parent before an automatic merge commit.",
  ],
  [
    HOOK_PATHS.huskyPreCommit,
    "the tracked pre-commit hook so Zedbee runs before each commit.",
  ],
  ...LEFTHOOK_YAML_FILES.map((path): [string, string] => [
    path,
    LEFTHOOK_DESCRIPTION,
  ]),
  [
    "package.json",
    "package.json to configure hook setup while preserving existing scripts.",
  ],
  [
    HOOK_PATHS.huskyInstaller,
    "the tracked installer used by prepare; it skips CI and installs without Zedbee.",
  ],
]);

export function isHuskyRuntimeFile(file: InitFileChange): boolean {
  return file.relativePath.startsWith(".husky/_/");
}

export function initFileDescription(file: InitFileChange): string {
  const action = file.before === null ? "Create" : "Update";
  const description = isHuskyRuntimeFile(file)
    ? "Husky's hook helpers."
    : (FILE_DESCRIPTIONS.get(file.relativePath) ??
      "this file as part of Zedbee initialization.");
  return `${action} ${description}`;
}
