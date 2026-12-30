import { cp } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestGitRepository } from "./git-repository.js";

const STARTER = fileURLToPath(new URL("../../src/checkout", import.meta.url));

/** Replaces what the installed stand-in CLI does; `body` may return an exit code. */
export async function writeInstalledCli(
  repository: TestGitRepository,
  body: string,
  folder = ".",
): Promise<void> {
  await repository.write(
    `${folder}/node_modules/zedbee/dist/cli.js`,
    `exports.main = async () => { ${body}\n };\n`,
  );
}

/** Installs a stand-in Swarm that hooks can really start. */
export async function installSwarm(
  repository: TestGitRepository,
  body: string,
  folder = ".",
): Promise<void> {
  await repository.write(
    `${folder}/node_modules/zedbee/package.json`,
    JSON.stringify({ name: "zedbee", bin: { zedbee: "dist/cli.js" } }),
  );
  await writeInstalledCli(repository, body, folder);
  await cp(
    STARTER,
    join(repository.root, folder, "node_modules/zedbee/dist/checkout"),
    { recursive: true },
  );
}
