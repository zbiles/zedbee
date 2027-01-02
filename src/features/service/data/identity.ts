import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { ServiceUnavailableError } from "#src/core/platform/service-unavailable.js";
import { SOURCE_CONDITION } from "#src/core/platform/source-node-options.js";
import { SHA256_HEX, sha256Hex } from "#src/shared/sha256.js";

export interface ServiceIdentity {
  readonly key: string;
  readonly content: string;
  readonly entry: string;
  readonly directory: string;
}

/** The metadata worker entry: the .mjs shim under tsx, the built .js otherwise. */
function identityWorkerEntry(): URL {
  const source = new URL(import.meta.url).pathname.endsWith(".ts");
  return new URL(
    source ? "./identity-source-worker.mjs" : "./identity-worker.js",
    import.meta.url,
  );
}

/** Describes the installation in a worker; settlement includes worker exit. */
export function installationIdentity(
  root: string,
  tree: string,
): Promise<string> {
  const entry = identityWorkerEntry();
  return new Promise((resolve, reject) => {
    const worker = new Worker(entry, {
      execArgv: [...SOURCE_CONDITION],
      workerData: { root, tree },
    });
    let content: string | undefined;
    let failed = false;
    let cause: unknown;
    worker.on("message", (value: unknown) => {
      if (
        content !== undefined ||
        typeof value !== "string" ||
        !SHA256_HEX.test(value)
      )
        failed = true;
      else content = value;
    });
    worker.once("error", (error) => {
      failed = true;
      cause = error;
    });
    worker.once("exit", (code) => {
      if (code !== 0 || failed || content === undefined)
        reject(new ServiceUnavailableError({ cause }));
      else resolve(content);
    });
  });
}

export async function serviceLocation(directory?: string) {
  const source = new URL(import.meta.url).pathname.endsWith(".ts"),
    tree = source ? "src" : "dist";
  const root = await realpath(
    fileURLToPath(new URL("../../../../", import.meta.url)),
  );
  const runtime = [
    await realpath(process.execPath),
    process.version,
    process.versions.modules,
    process.platform,
    process.arch,
  ];
  const key = sha256Hex(JSON.stringify(["zedbee-service-v1", root, runtime]));
  return {
    key,
    root,
    tree,
    entry: join(
      root,
      tree,
      "features",
      "service",
      `entry.${source ? "ts" : "js"}`,
    ),
    directory:
      directory ?? join(await realpath(tmpdir()), `zedbee-${key.slice(0, 24)}`),
  };
}

export async function serviceIdentity(
  directory?: string,
): Promise<ServiceIdentity> {
  const location = await serviceLocation(directory);
  return {
    key: location.key,
    entry: location.entry,
    directory: location.directory,
    content: sha256Hex(
      JSON.stringify([
        location.key,
        await installationIdentity(location.root, location.tree),
      ]),
    ),
  };
}
