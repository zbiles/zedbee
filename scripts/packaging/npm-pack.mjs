import { runCommand } from "../shared/run-command.mjs";

/**
 * Pack one directory without running its lifecycle scripts, and return npm's
 * JSON description. Omit the destination to list the files without packing.
 */
export function npmPack({
  cwd,
  directory,
  cache,
  destination,
  label = "npm pack",
  stderr,
}) {
  return runCommand(
    "npm",
    [
      "pack",
      ...(directory === undefined ? [] : [directory]),
      "--json",
      "--ignore-scripts",
      ...(destination === undefined
        ? ["--dry-run"]
        : ["--pack-destination", destination]),
    ],
    {
      cwd,
      env:
        cache === undefined
          ? process.env
          : { ...process.env, npm_config_cache: cache },
      label,
      stderr,
    },
  );
}
