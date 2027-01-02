import { spawnSync } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validatePinnedRelease } from "../../plugins/swarm/scripts/download-cli.mjs";
import { isContainedPath } from "../shared/contained-path.mjs";
import { jsonText } from "../shared/json-file.mjs";
import { withTemporaryDirectoryAsync } from "../shared/temporary-directory.mjs";
import {
  assertPluginIdentity,
  assertPluginListing,
  claudeManifest,
} from "./plugin-manifest.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const PLUGIN_FILES = Object.freeze([
  "plugin.json",
  ".claude-plugin/plugin.json",
  "LICENSE",
  "README.md",
  "assets/icon.svg",
  "references/cli-release.json",
  "references/onboarding.md",
  "references/setup.md",
  "references/scan.md",
  "scripts/download-cli.mjs",
  "scripts/install-dependency.mjs",
  ...["scan", "fix", "doctor"].map((name) => `skills/${name}/SKILL.md`),
]);

async function pluginFile(root, path) {
  const expectedRoot = join(await realpath(root), "plugins/swarm");
  const pluginRoot = await realpath(expectedRoot);
  if (pluginRoot !== expectedRoot) throw new Error("Unsafe plugin directory.");
  const candidate = join(pluginRoot, path);
  if (
    !isContainedPath(pluginRoot, await realpath(candidate)) ||
    (await lstat(candidate)).isSymbolicLink() ||
    !(await lstat(candidate)).isFile()
  )
    throw new Error("Unsafe plugin file.");
  return candidate;
}

async function readPluginFile(root, path) {
  return readFile(await pluginFile(root, path), "utf8");
}

async function writeGeneratedFile(root, path, content) {
  // Never follow a checked-in generated-file symlink.
  const target = join(root, "plugins/swarm", path);
  await mkdir(dirname(target), { recursive: true });
  try {
    if ((await lstat(target)).isSymbolicLink())
      throw new Error("Unsafe generated plugin file.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if ((await realpath(dirname(target))) !== dirname(target))
    throw new Error("Unsafe generated plugin directory.");
  await writeFile(target, content);
}

/** Plugin files that are copies of, or derived from, files kept elsewhere. */
async function generatedPluginFiles(root, manifest) {
  return {
    ".claude-plugin/plugin.json": jsonText(claudeManifest(manifest)),
    LICENSE: await readFile(join(root, "LICENSE"), "utf8"),
    "scripts/install-dependency.mjs": await readFile(
      join(root, "src/features/init/data/install-dependency.mjs"),
      "utf8",
    ),
  };
}

export async function checkPlugin(root = ROOT, { write = false } = {}) {
  root = await realpath(root);
  const manifest = JSON.parse(await readPluginFile(root, "plugin.json"));
  assertPluginIdentity(manifest);
  assertPluginListing(manifest);
  validatePinnedRelease(
    JSON.parse(await readPluginFile(root, "references/cli-release.json")),
  );
  const generated = await generatedPluginFiles(root, manifest);
  for (const [path, content] of Object.entries(generated)) {
    if (write) await writeGeneratedFile(root, path, content);
    if ((await readPluginFile(root, path)) !== content)
      throw new Error(`Generated plugin file is stale: ${path}`);
  }
  for (const path of PLUGIN_FILES) await pluginFile(root, path);
  return manifest;
}

async function assertNewArchive(archive) {
  try {
    await lstat(archive);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  throw new Error(
    "Plugin archive already exists; preserve the existing artifact.",
  );
}

export async function preparePlugin(outputDirectory, root = ROOT) {
  root = await realpath(root);
  const manifest = await checkPlugin(root);
  const output = await realpath(resolve(outputDirectory));
  return withTemporaryDirectoryAsync(
    "zedbee-plugin-package-",
    async (staging) => {
      for (const path of PLUGIN_FILES) {
        await mkdir(dirname(join(staging, path)), { recursive: true });
        await copyFile(await pluginFile(root, path), join(staging, path));
      }
      const archive = join(output, `swarm-${manifest.version}.zip`);
      await assertNewArchive(archive);
      const stagedArchive = join(staging, "swarm.zip");
      const result = spawnSync(
        "zip",
        ["-X", "-q", stagedArchive, ...PLUGIN_FILES],
        { cwd: staging, encoding: "utf8" },
      );
      if (result.error || result.status !== 0)
        throw new Error(
          "Could not create the Swarm plugin archive; zip is required.",
        );
      await copyFile(stagedArchive, archive, constants.COPYFILE_EXCL);
      return { archive, version: manifest.version, files: [...PLUGIN_FILES] };
    },
  );
}
