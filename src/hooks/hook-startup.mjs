// This entry point deliberately depends only on Node built-ins: it must still
// start when a package needed by the real CLI is absent from this checkout.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cli = process.argv[2];
const project = cli.slice(0, cli.indexOf("/node_modules/zedbee/")) || ".";
let loaded;
try {
  // argv[1] is this bootstrap, so cli.js does not invoke its direct entry.
  loaded = await import(pathToFileURL(resolve(cli)).href);
} catch (error) {
  if (
    error?.code === "ERR_MODULE_NOT_FOUND" ||
    error?.code === "MODULE_NOT_FOUND"
  ) {
    console.error(
      "Zedbee could not start because a dependency is unavailable in this checkout.",
    );
    console.error(
      existsSync(join(project, "package-lock.json"))
        ? `Run npm ci in ${project}.`
        : "Restore this checkout's dependencies using the repository's package-manager instructions.",
    );
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exitCode = 2;
}
if (loaded) {
  if (typeof loaded.main !== "function") {
    console.error(
      "Zedbee could not start: the installed CLI is incomplete. Restore this checkout's dependencies.",
    );
    process.exitCode = 2;
  } else {
    process.argv.splice(1, 1);
    process.exitCode = await loaded.main();
  }
}
