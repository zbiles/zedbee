import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { commandInvocation } from "./command-invocation.mjs";
import { assertCanonicalPackedContents } from "./check-package-contents.mjs";
import {
  constants,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";

export function previewVersion(beta, revision) {
  if (
    !/^\d+\.\d+\.\d+-beta\.(?:0|[1-9]\d*)$/.test(beta) ||
    !/^[0-9a-f]{40}$/.test(revision)
  )
    throw new Error(
      "Expected an exact beta version and full Git SHA-1 revision.",
    );
  return `${beta}.preview.g${revision}`;
}

function run(command, args, cwd) {
  const invocation = commandInvocation(command, args);
  return execFileSync(invocation.executable, invocation.args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  }).trim();
}

function main() {
  const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
  const [beta, destination] = process.argv.slice(2);
  if (!beta || !destination || process.argv.length !== 4)
    throw new Error(
      "Usage: node scripts/pack-preview.mjs <beta-version> <existing-output-directory>",
    );
  const revision = run("git", ["rev-parse", "--verify", "HEAD^{commit}"], root);
  const version = previewVersion(beta, revision);
  const clean = () => {
    if (run("git", ["status", "--porcelain", "--untracked-files=all"], root))
      throw new Error(
        "Preview packaging requires a clean checkout of the reviewed commit.",
      );
    if (run("git", ["rev-parse", "HEAD"], root) !== revision)
      throw new Error("HEAD changed during preview packaging.");
  };
  clean();
  const temp = mkdtempSync(join(tmpdir(), "zedbee-preview-"));
  try {
    run("npm", ["run", "prepack"], root);
    clean();
    const packedOutput = run(
      "npm",
      ["pack", "--json", "--ignore-scripts", "--pack-destination", temp],
      root,
    );
    assertCanonicalPackedContents(root, packedOutput);
    const packed = JSON.parse(packedOutput);
    clean();
    run("tar", ["-xzf", join(temp, packed[0].filename), "-C", temp], root);
    const staged = join(temp, "package");
    const path = join(staged, "package.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    const files = packed[0].files.filter(
      (file) => file.path !== "package.json",
    );
    const digest = (base, file) =>
      createHash("sha256")
        .update(readFileSync(join(base, file.path)))
        .digest("hex");
    const hashes = new Map(
      files.map((file) => [file.path, digest(staged, file)]),
    );
    if (manifest.name !== "zedbee")
      throw new Error("Unexpected package identity.");
    manifest.version = version;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
    const result = JSON.parse(
      run(
        "npm",
        ["pack", "--json", "--ignore-scripts", "--pack-destination", temp],
        staged,
      ),
    );
    if (
      result[0]?.name !== "zedbee" ||
      result[0]?.version !== version ||
      result[0]?.filename !== `zedbee-${version}.tgz`
    )
      throw new Error("Unexpected preview package identity.");
    const afterFiles = result[0].files.filter(
      (file) => file.path !== "package.json",
    );
    if (
      JSON.stringify(files) !== JSON.stringify(afterFiles) ||
      JSON.stringify(packed[0].bundled) !== JSON.stringify(result[0].bundled)
    )
      throw new Error(
        "Preview package file list or bundled dependencies changed.",
      );
    const verified = join(temp, "verified");
    mkdirSync(verified);
    run("tar", ["-xzf", join(temp, result[0].filename), "-C", verified], root);
    for (const file of afterFiles)
      if (digest(join(verified, "package"), file) !== hashes.get(file.path))
        throw new Error(`Preview package content changed: ${file.path}`);
    clean();
    const output = join(resolve(destination), result[0].filename);
    copyFileSync(
      join(temp, result[0].filename),
      output,
      constants.COPYFILE_EXCL,
    );
    process.stdout.write(`${output}\n`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
