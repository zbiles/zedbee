import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it("invalidates only npm's generated hidden lock before packing", async () => {
  const module = await import("../../scripts/release-pack-manifests.mjs").catch(
    () => undefined,
  );
  expect(module?.refreshPackManifests).toBeTypeOf("function");
  const root = await mkdtemp(join(tmpdir(), "zedbee-pack-manifests-"));
  try {
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "package-lock.json"), "root lock");
    await writeFile(
      join(root, "node_modules/.package-lock.json"),
      "hidden lock",
    );
    module!.refreshPackManifests(root);
    await expect(
      readFile(join(root, "node_modules/.package-lock.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(join(root, "package-lock.json"), "utf8")).toBe(
      "root lock",
    );
    module!.refreshPackManifests(root);
    await mkdir(join(root, "node_modules/.package-lock.json"));
    expect(() => module!.refreshPackManifests(root)).toThrow();
    expect(await readFile(join(root, "package-lock.json"), "utf8")).toBe(
      "root lock",
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("packs the same manifest-filtered bundled files from fresh and used npm trees", async () => {
  const { execFileSync } = await import("node:child_process");
  const { utimes } = await import("node:fs/promises");
  const commandModule = ["../../scripts", "command-invocation.mjs"].join("/");
  const { commandInvocation } = (await import(commandModule)) as {
    commandInvocation(
      command: string,
      args: string[],
    ): { executable: string; args: string[] };
  };
  const { refreshPackManifests } =
    await import("../../scripts/release-pack-manifests.mjs");
  const root = await mkdtemp(join(tmpdir(), "zedbee-pack-fresh-tree-"));
  const project = join(root, "project"),
    dependency = join(root, "dependency"),
    cache = join(root, "cache");
  await mkdir(project);
  await mkdir(dependency);
  await mkdir(cache);
  const npm = (args: string[]) => {
    const invocation = commandInvocation("npm", args);
    return execFileSync(invocation.executable, invocation.args, {
      cwd: project,
      encoding: "utf8",
      env: { ...process.env, npm_config_cache: cache },
      stdio: ["ignore", "pipe", "pipe"],
    });
  };
  try {
    await writeFile(
      join(dependency, "package.json"),
      JSON.stringify({
        name: "fixture-dep",
        version: "1.0.0",
        files: ["index.js"],
      }),
    );
    await writeFile(join(dependency, "index.js"), "module.exports = 1;");
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({
        name: "fixture-root",
        version: "1.0.0",
        dependencies: { "fixture-dep": "file:../dependency" },
        bundleDependencies: ["fixture-dep"],
      }),
    );
    npm([
      "install",
      "--install-links",
      "--offline",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ]);
    const hidden = join(project, "node_modules/.package-lock.json");
    await writeFile(
      join(project, "node_modules/fixture-dep/extra.txt"),
      "excluded",
    );
    const later = new Date(Date.now() + 3000);
    await utimes(hidden, later, later);
    const pack = () =>
      JSON.parse(
        npm(["pack", "--json", "--ignore-scripts", "--pack-destination", root]),
      )[0]
        .files.map((file: { path: string }) => file.path as string)
        .sort();
    // Some npm versions already respect the installed manifest with a hidden lock.
    // Both behaviors must converge to the same filtered result after invalidation.
    pack();
    refreshPackManifests(project);
    const fresh = pack();
    expect(fresh).toContain("node_modules/fixture-dep/index.js");
    expect(fresh).not.toContain("node_modules/fixture-dep/extra.txt");
    refreshPackManifests(project);
    expect(pack()).toEqual(fresh);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
