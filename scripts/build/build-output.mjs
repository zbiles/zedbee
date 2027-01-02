import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { copyVendoredDependencies } from "../packaging/vendored-inventory.mjs";
import { sha256File } from "../shared/hash.mjs";
import { copyManagedHooks } from "./managed-react-hooks.mjs";
import {
  COPIED_RUNTIME_FILES,
  RESOLVER_SHA256,
  RESOLVER_SOURCE,
} from "./copied-runtime-files.mjs";

export function cleanBuildOutput(root = process.cwd()) {
  const canonicalRoot = realpathSync(root);
  const output = join(canonicalRoot, "dist");
  let metadata;
  try {
    metadata = lstatSync(output);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  if (
    metadata.isSymbolicLink() ||
    !metadata.isDirectory() ||
    realpathSync(output) !== output ||
    dirname(output) !== canonicalRoot ||
    basename(output) !== "dist"
  ) {
    throw new Error("Refused to clean an invalid build-output directory.");
  }
  rmSync(output, { recursive: true, force: false });
}

function makeCliExecutable(root) {
  const cli = join(root, "dist", "cli.js");
  const metadata = lstatSync(cli);
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    realpathSync(cli) !== cli ||
    dirname(dirname(cli)) !== root ||
    basename(dirname(cli)) !== "dist" ||
    basename(cli) !== "cli.js"
  ) {
    throw new Error("Refused to finalize an invalid CLI build output.");
  }
  if (process.platform !== "win32") chmodSync(cli, 0o755);
}

function copyRuntimeFiles(root) {
  const resolver = join(root, RESOLVER_SOURCE);
  if (
    lstatSync(resolver).isSymbolicLink() ||
    sha256File(resolver) !== RESOLVER_SHA256
  )
    throw new Error("Invalid pinned Knip resolver build asset");
  for (const { source, output } of COPIED_RUNTIME_FILES) {
    mkdirSync(dirname(join(root, output)), { recursive: true });
    copyFileSync(join(root, source), join(root, output));
  }
}

/** Add everything the compiler does not emit to a freshly compiled dist. */
export function finalizeBuildOutput(cwd = process.cwd()) {
  const root = realpathSync(cwd);
  copyVendoredDependencies(root);
  copyManagedHooks(root);
  makeCliExecutable(root);
  copyRuntimeFiles(root);
}
