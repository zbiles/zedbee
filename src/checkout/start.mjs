// Starts the Swarm a checkout installed: `node start.mjs <folder> [arguments]`.
// <folder> holds node_modules/zedbee, relative to the repository root. A new
// worktree runs the main checkout's copy of this file, which installs the
// worktree's own packages first. With no arguments it only makes sure Swarm is
// installed, so that a hook can stop before the project's other steps.
// Node built-ins only: this must run when any package is missing.
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installWorktreePackages } from "./worktree-packages.mjs";

const [folder = ".", ...args] = process.argv.slice(2);

function repositoryRoot() {
  for (let path = process.cwd(); ; path = dirname(path)) {
    if (existsSync(join(path, ".git"))) return path;
    if (dirname(path) === path) return process.cwd();
  }
}

function explainMissingPackages(project, detail) {
  console.error(
    "Zedbee could not start because a dependency is unavailable in this checkout.",
  );
  console.error(
    existsSync(join(project, "package-lock.json"))
      ? `Run npm ci in ${folder}.`
      : "Restore this checkout's dependencies using the repository's package-manager instructions.",
  );
  console.error(detail);
  console.error("No scan ran.");
}

async function runCli(cli) {
  // argv still names this file, so cli.js does not start itself on import.
  const loaded = await import(pathToFileURL(cli).href);
  if (typeof loaded.main !== "function")
    throw new Error(
      "Zedbee could not start: the installed CLI is incomplete. Restore this checkout's dependencies.",
    );
  process.argv = [process.argv[0], cli, ...args];
  return loaded.main();
}

const root = repositoryRoot();
const project = join(root, folder);
const cli = resolve(project, "node_modules/zedbee/dist/cli.js");
try {
  await installWorktreePackages(root, {
    report: (message) => console.error(message),
  });
  if (!existsSync(cli)) {
    explainMissingPackages(project, `Missing file: ${cli}`);
    process.exitCode = 2;
  } else if (args.length > 0) process.exitCode = await runCli(cli);
} catch (error) {
  if (
    error?.code === "ERR_MODULE_NOT_FOUND" ||
    error?.code === "MODULE_NOT_FOUND"
  )
    explainMissingPackages(project, error.message);
  else console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
}
