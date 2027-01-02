#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CommandDependencies } from "./app/command-dependencies.js";
import { UserDirectories } from "./shared/settings/directories.js";

export async function runCli(
  argv: readonly string[] = process.argv,
  dependencies: CommandDependencies = {},
): Promise<number> {
  return (await import("./app/program.js")).runCli(argv, dependencies);
}

export async function main(
  argv: readonly string[] = process.argv,
): Promise<number> {
  // Node reuses compiled code between runs; it carries on if this fails.
  enableCompileCache(new UserDirectories().compiledCode);
  let implementation: typeof import("./app/program.js");
  try {
    implementation = await import("./app/program.js");
  } catch (error) {
    if (
      argv.includes("--hook-invocation") &&
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ERR_MODULE_NOT_FOUND" ||
        error.code === "MODULE_NOT_FOUND")
    ) {
      const cli = (argv[1] ?? "").replaceAll("\\", "/");
      const index = cli.indexOf("/node_modules/zedbee/");
      const project = index < 0 ? "." : cli.slice(0, index) || ".";
      console.error(
        "Zedbee could not start because a dependency is unavailable in this checkout.",
      );
      console.error(
        existsSync(join(project, "package-lock.json"))
          ? `Run npm ci in ${project}.`
          : "Restore this checkout's dependencies using the repository's package-manager instructions.",
      );
      console.error(error instanceof Error ? error.message : String(error));
      return 2;
    }
    throw error;
  }
  return implementation.main(argv);
}

/**
 * A closed terminal or a finished `| head` must not crash a command before it
 * removes its temporary files. The command goes on without anyone reading it.
 */
function ignoreClosedOutput(): void {
  for (const stream of [process.stdout, process.stderr])
    stream.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE" && error.code !== "EIO") throw error;
    });
}

const entry = process.argv[1];

if (
  entry !== undefined &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  ignoreClosedOutput();
  process.exitCode = await main();
}
