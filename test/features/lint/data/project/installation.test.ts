import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { resolveProjectEslintInstallation } from "../../../../../src/features/lint/data/project/installation.js";

const ESLINT = { eslint: "9.39.5" };

interface Project {
  /** Merged into the root package.json and its copy in the lockfile. */
  readonly manifest: Record<string, unknown>;
  /** Other package-lock.json entries, by path. */
  readonly locked?: Record<string, Record<string, unknown>>;
  /** Other package.json files: tracked ones, and ones npm installed. */
  readonly tracked?: Record<string, Record<string, unknown>>;
  readonly installed?: Record<string, Record<string, unknown>>;
  /** Links in node_modules, by path, and the folders they point to. */
  readonly links?: Record<string, string>;
}

async function resolveIn(project: Project) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "zedbee-npm-")));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const [checkout, snapshot] = [join(root, "live"), join(root, "snapshot")];
  const put = async (base: string, path: string, value: unknown) => {
    await mkdir(dirname(join(base, path)), { recursive: true });
    await writeFile(join(base, path), JSON.stringify(value));
  };
  const manifest = { devDependencies: ESLINT, ...project.manifest };
  const tracked = {
    "package.json": manifest,
    "package-lock.json": {
      lockfileVersion: 3,
      packages: {
        "": manifest,
        "node_modules/eslint": { version: "9.39.5" },
        ...project.locked,
      },
    },
    ...project.tracked,
  };
  for (const base of [checkout, snapshot])
    for (const [path, value] of Object.entries(tracked))
      await put(base, path, value);
  const installed = {
    "node_modules/eslint/package.json": { version: "9.39.5" },
    "node_modules/eslint/lib/api.js": "",
    ...project.installed,
  };
  for (const [path, value] of Object.entries(installed))
    await put(checkout, path, value);
  for (const [path, target] of Object.entries(project.links ?? {})) {
    await mkdir(dirname(join(checkout, path)), { recursive: true });
    await symlink(join(checkout, target), join(checkout, path));
  }
  return resolveProjectEslintInstallation(checkout, ".", snapshot);
}

const accepted = { version: "9.39.5" };
const inconsistent = { code: "PROJECT_ESLINT_INSTALL_INCONSISTENT" };
const missing = { code: "PROJECT_ESLINT_INSTALL_MISSING" };

const workspaces: Project = {
  manifest: { workspaces: ["packages/*"], dependencies: { b: "*" } },
  locked: {
    "node_modules/b": { resolved: "packages/b", link: true },
    "packages/b": { name: "b" },
  },
  tracked: { "packages/b/package.json": { name: "b", private: true } },
};

describe("an npm installation that matches its lockfile", () => {
  it("may link a workspace that has no version", async () => {
    await expect(
      resolveIn({ ...workspaces, links: { "node_modules/b": "packages/b" } }),
    ).resolves.toMatchObject(accepted);
  });

  it.each([
    ["a tag", "latest"],
    ["another name", "npm:other@^1.0.0"],
    ["a Git repository", "github:someone/b"],
    ["a version replaced by overrides", "^3.0.0"],
  ])("may have a dependency declared as %s", async (_name, specifier) => {
    await expect(
      resolveIn({
        manifest: { dependencies: { b: specifier } },
        locked: { "node_modules/b": { version: "1.2.0" } },
        installed: { "node_modules/b/package.json": { version: "1.2.0" } },
      }),
    ).resolves.toMatchObject(accepted);
  });

  it("may leave out an optional package for another system", async () => {
    await expect(
      resolveIn({
        manifest: { optionalDependencies: { b: "^1.0.0" } },
        locked: { "node_modules/b": { version: "1.2.0", optional: true } },
      }),
    ).resolves.toMatchObject(accepted);
  });

  it("may leave out a peer that npm did not install", async () => {
    await expect(
      resolveIn({ manifest: { peerDependencies: { b: "^1.0.0" } } }),
    ).resolves.toMatchObject(accepted);
  });
});

describe("an npm installation that does not match its lockfile", () => {
  it("has another version", async () => {
    await expect(
      resolveIn({
        manifest: { dependencies: { b: "^1.0.0" } },
        locked: { "node_modules/b": { version: "1.2.0" } },
        installed: { "node_modules/b/package.json": { version: "1.1.0" } },
      }),
    ).rejects.toMatchObject(inconsistent);
  });

  it("links another folder than the workspace", async () => {
    await expect(
      resolveIn({
        ...workspaces,
        installed: { "other/package.json": { name: "b" } },
        links: { "node_modules/b": "other" },
      }),
    ).rejects.toMatchObject(inconsistent);
  });

  it("has a package that the lockfile does not", async () => {
    await expect(
      resolveIn({
        manifest: { dependencies: { b: "^1.0.0" } },
        installed: { "node_modules/b/package.json": { version: "1.1.0" } },
      }),
    ).rejects.toMatchObject(inconsistent);
  });

  it.each([
    ["package", { dependencies: { b: "^1.0.0" } }],
    ["peer", { peerDependencies: { b: "^1.0.0" } }],
  ])("lacks a %s in the lockfile", async (_name, manifest) => {
    await expect(
      resolveIn({
        manifest,
        locked: { "node_modules/b": { version: "1.2.0" } },
      }),
    ).rejects.toMatchObject(missing);
  });
});
