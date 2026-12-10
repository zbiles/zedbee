#!/usr/bin/env node
// Offline release preparation: inputs are the official Ruff release archives.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  copyFile,
  chmod,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(
  await readFile(join(root, "package.json"), "utf8"),
);
if (
  typeof version !== "string" ||
  !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)
)
  throw new Error("Invalid core package version");
const pins = JSON.parse(
  await readFile(join(root, "src/checks/python/pins.json"), "utf8"),
);
const [sourceArg, outputArg] = process.argv.slice(2);
if (!sourceArg || !outputArg)
  throw new Error(
    "Usage: node scripts/pack-python-companion.mjs <official-archives-directory> <output-directory>",
  );
const source = resolve(sourceArg),
  output = resolve(outputArg);
const digest = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");
const ensureDigest = async (path, expected) => {
  if ((await digest(path)) !== expected)
    throw new Error(`Integrity check failed: ${path}`);
};
await mkdir(output, { recursive: true });
const temp = await mkdtemp(join(tmpdir(), "zedbee-python-pack-"));
try {
  const optionalDependencies = {};
  for (const {
    os,
    cpu,
    archiveSuffix,
    archiveSha256,
    binarySha256,
  } of pins.targets) {
    const name = `zedbee-python-${os}-${cpu}`;
    const archive = join(source, `ruff-${archiveSuffix}`);
    await ensureDigest(archive, archiveSha256);
    const unpack = join(temp, `unpack-${os}-${cpu}`),
      pkg = join(temp, `${os}-${cpu}`);
    await mkdir(unpack);
    await mkdir(pkg);
    if (archive.endsWith(".zip"))
      execFileSync("unzip", ["-q", archive, "-d", unpack]);
    else execFileSync("tar", ["-xzf", archive, "-C", unpack]);
    const binaryName = os === "win32" ? "ruff.exe" : "ruff";
    const binary =
      os === "win32"
        ? join(unpack, binaryName)
        : join(unpack, `ruff-${archiveSuffix.slice(0, -7)}`, binaryName);
    await ensureDigest(binary, binarySha256);
    await copyFile(binary, join(pkg, binaryName));
    await chmod(join(pkg, binaryName), 0o755);
    await copyFile(
      join(root, "packages/zedbee-python/licenses/ruff.txt"),
      join(pkg, "LICENSE"),
    );
    await writeFile(
      join(pkg, "README.md"),
      `Ruff 0.17.6 for ${os} ${cpu}. Official upstream release: https://github.com/astral-sh/ruff/releases/tag/0.17.6\n`,
    );
    await writeFile(
      join(pkg, "package.json"),
      JSON.stringify(
        {
          name,
          version,
          os: [os],
          cpu: [cpu],
          ...(os === "linux" ? { libc: ["glibc"] } : {}),
          license: "MIT",
          files: [binaryName, "LICENSE", "README.md"],
        },
        null,
        2,
      ),
    );
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--pack-destination", output],
      { cwd: pkg, stdio: "inherit" },
    );
    optionalDependencies[name] = version;
  }
  const companion = join(temp, "companion");
  await mkdir(companion);
  for (const [name, expected] of Object.entries(pins.parserInputs)) {
    const metadata = JSON.parse(
      await readFile(join(root, "node_modules", name, "package.json"), "utf8"),
    );
    if (metadata.version !== expected)
      throw new Error(`Unexpected ${name} version: ${metadata.version}`);
  }
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/esbuild/bin/esbuild"),
      join(root, "node_modules/@lezer/python/dist/index.js"),
      "--bundle",
      "--format=esm",
      "--platform=node",
      `--outfile=${join(companion, "parser.js")}`,
      "--legal-comments=inline",
    ],
    { cwd: root, stdio: "inherit" },
  );
  await ensureDigest(join(companion, "parser.js"), pins.parserSha256);
  await import("node:fs/promises").then(({ cp }) =>
    cp(
      join(root, "packages/zedbee-python/licenses"),
      join(companion, "licenses"),
      { recursive: true },
    ),
  );
  await copyFile(
    join(root, "packages/zedbee-python/README.md"),
    join(companion, "README.md"),
  );
  await writeFile(
    join(companion, "package.json"),
    JSON.stringify(
      {
        name: "zedbee-python",
        version,
        type: "module",
        license: "MIT",
        files: ["parser.js", "licenses", "README.md"],
        optionalDependencies,
      },
      null,
      2,
    ),
  );
  execFileSync(
    "npm",
    ["pack", "--ignore-scripts", "--pack-destination", output],
    { cwd: companion, stdio: "inherit" },
  );
} finally {
  await rm(temp, { recursive: true, force: true });
}
