#!/usr/bin/env node
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { CliDependencies } from "./cli-implementation.js";
export type { CliDependencies } from "./cli-implementation.js";
export { scanTimeoutOverrides } from "./cli-options.js";

export async function runCli(
  argv: readonly string[] = process.argv,
  dependencies: CliDependencies = {},
): Promise<number> {
  return (await import("./cli-implementation.js")).runCli(argv, dependencies);
}

export async function main(
  argv: readonly string[] = process.argv,
): Promise<number> {
  let implementation: typeof import("./cli-implementation.js");
  try {
    implementation = await import("./cli-implementation.js");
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

const entry = process.argv[1];
if (
  entry !== undefined &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main();
}
