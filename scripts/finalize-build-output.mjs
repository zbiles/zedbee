import { copyManagedHooks } from "./generate-managed-react-hooks.mjs";
import {
  chmodSync,
  lstatSync,
  realpathSync,
  readFileSync,
  copyFileSync,
  mkdirSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { copyVendoredDependencies } from "./vendored-dependencies.mjs";

const root = realpathSync(process.cwd());
copyVendoredDependencies(root);
copyManagedHooks(root);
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

const resolver = join(root, "assets", "oxc-resolver", "resolver.wasm");
if (
  lstatSync(resolver).isSymbolicLink() ||
  createHash("sha256").update(readFileSync(resolver)).digest("hex") !==
    "07f08138508b5b5832874cd5218ee1b7ac4ee987e01fbdc1a825512d380658b9"
)
  throw new Error("Invalid pinned Knip resolver build asset");
for (const [source, target] of [
  ["resolver.wasm", "resolver.wasm"],
  ["LICENSE", "resolver.LICENSE"],
  ["provenance.json", "resolver.provenance.json"],
])
  copyFileSync(
    join(root, "assets", "oxc-resolver", source),
    join(root, "dist", "checks", "dead-code", target),
  );

for (const file of ["install-dependency.mjs", "install-dependency.d.mts"])
  copyFileSync(
    join(root, "src", "setup", file),
    join(root, "dist", "setup", file),
  );

mkdirSync(join(root, "dist", "checkout"), { recursive: true });
for (const file of [
  "start.mjs",
  "install-record.mjs",
  "worktree-packages.mjs",
  "worktree-packages.d.mts",
])
  copyFileSync(
    join(root, "src", "checkout", file),
    join(root, "dist", "checkout", file),
  );
