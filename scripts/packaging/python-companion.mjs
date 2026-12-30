import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256File } from "../shared/hash.mjs";
import { readJson } from "../shared/json-file.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";

const LICENSE_NAMES = [
  "ruff",
  "lezer-python",
  "lezer-common",
  "lezer-lr",
  "lezer-highlight",
];

function readCoreVersion(root) {
  const { version } = readJson(join(root, "package.json"));
  if (
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
  )
    throw new Error("Invalid core package version");
  return version;
}

function ensureDigest(path, expected) {
  if (sha256File(path) !== expected)
    throw new Error(`Integrity check failed: ${path}`);
}

/** Copy the verified Ruff program for one platform out of its archive. */
function packRuffBinary(target, { source, output, scratch }) {
  const { os, cpu, asset, archiveSuffix } = target;
  const archive = join(source, `ruff-${archiveSuffix}`);
  ensureDigest(archive, target.archiveSha256);
  const unpack = join(scratch, `unpack-${os}-${cpu}`);
  mkdirSync(unpack);
  if (archive.endsWith(".zip"))
    execFileSync("unzip", ["-q", archive, "-d", unpack]);
  else execFileSync("tar", ["-xzf", archive, "-C", unpack]);
  const binary =
    os === "win32"
      ? join(unpack, "ruff.exe")
      : join(unpack, `ruff-${archiveSuffix.slice(0, -7)}`, "ruff");
  ensureDigest(binary, target.binarySha256);
  copyFileSync(binary, join(output, asset));
  chmodSync(join(output, asset), 0o755);
}

function bundleParser({ root, output, pins }) {
  for (const [name, expected] of Object.entries(pins.parserInputs)) {
    const metadata = readJson(join(root, "node_modules", name, "package.json"));
    if (metadata.version !== expected)
      throw new Error(`Unexpected ${name} version: ${metadata.version}`);
  }
  const parser = join(output, pins.parserAsset);
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/esbuild/bin/esbuild"),
      join(root, "node_modules/@lezer/python/dist/index.js"),
      "--bundle",
      "--format=esm",
      "--platform=node",
      `--outfile=${parser}`,
      "--legal-comments=inline",
    ],
    { cwd: root, stdio: "inherit" },
  );
  ensureDigest(parser, pins.parserSha256);
}

function writeNotices({ root, output, pins, version }) {
  for (const name of LICENSE_NAMES)
    copyFileSync(
      join(root, "packages/zedbee-python/licenses", `${name}.txt`),
      join(output, `zedbee-python-license-${name}.txt`),
    );
  writeFileSync(
    join(output, "zedbee-python-release-notices.txt"),
    `Zedbee Python runtime ${version} contains Ruff ${pins.ruffVersion} and the Lezer parser. Distribute all zedbee-python-license-*.txt files alongside the runtime assets. Ruff source: https://github.com/astral-sh/ruff/releases/tag/${pins.ruffVersion}\n`,
  );
}

/** Build the Python release assets from verified official archives. */
export function packPythonCompanion({ root, source, output }) {
  const version = readCoreVersion(root);
  const pins = readJson(join(root, "src/features/python/domain/pins.json"));
  mkdirSync(output, { recursive: true });
  withTemporaryDirectory("zedbee-python-pack-", (scratch) => {
    for (const target of pins.targets)
      packRuffBinary(target, { source, output, scratch });
    bundleParser({ root, output, pins });
    writeNotices({ root, output, pins, version });
  });
}
