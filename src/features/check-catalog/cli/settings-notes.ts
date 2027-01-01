import { unmatchedPatterns } from "../../../core/configuration/unmatched-patterns.js";
import type { ResolvedConfig } from "../../../core/configuration/resolved-config.js";
import { GitClient } from "../../../core/git/client.js";
import type { CommandIO } from "../../../shared/command/command-io.js";
import { displayRepositoryPath } from "../../../shared/display-text.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import type { ChecksCommandDependencies } from "../domain/contract.js";

/** Someone who just edited the settings would otherwise see the old ones. */
export async function noteUnstagedSettings(
  repositoryRoot: string,
  configPath: string | undefined,
  io: CommandIO,
  dependencies: ChecksCommandDependencies,
): Promise<void> {
  const path = await dependencies
    .unstagedConfigPath?.(
      repositoryRoot,
      new GitClient(repositoryRoot),
      configPath,
    )
    .catch(() => undefined);
  if (path !== undefined)
    io.writeStderr(
      `Changes to ${displayRepositoryPath(path)} are not staged, so they are not used here. Stage the file to use them.\n`,
    );
}

/** A pattern that matches nothing changes nothing, which is easy to miss. */
export function noteUnmatchedPatterns(
  config: ResolvedConfig,
  stagedPaths: readonly string[],
  io: CommandIO,
): void {
  const limit = LIMITS.results.unmatchedPatterns;
  const unmatched = unmatchedPatterns(config, stagedPaths);
  for (const { pattern, suggestion } of unmatched.slice(0, limit)) {
    const hint =
      suggestion === undefined
        ? ""
        : ` Did you mean ${displayRepositoryPath(suggestion)}?`;
    io.writeStderr(
      `The file pattern ${displayRepositoryPath(pattern)} in the settings matches no staged file.${hint}\n`,
    );
  }
  const hidden = unmatched.length - limit;
  if (hidden > 0)
    io.writeStderr(`${hidden} more file patterns match no staged file.\n`);
}
