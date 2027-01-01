import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { beforeAll, describe, expect, it } from "vitest";
import { installDependency } from "../../../../src/features/init/data/install-dependency.mjs";
import { createGitRepository } from "../../../helpers/git-repository.js";

const PACKAGE_SPEC = "zedbee@0.0.1";

const installed = new Map<string, boolean>();

beforeAll(async () => {
  for (const manager of ["npm", "pnpm", "yarn", "bun"] as const) {
    const { exitCode } = await execa(manager, ["--version"], {
      reject: false,
    });
    installed.set(manager, exitCode === 0);
  }
});

/** A package named zedbee that leaves a file behind if its scripts run. */
async function packedPackage(marker: string): Promise<string> {
  const source = await createGitRepository("zedbee-packed-");
  await source.write(
    "package.json",
    JSON.stringify({
      name: "zedbee",
      version: "0.0.1",
      bin: { zedbee: "cli.js" },
      scripts: {
        postinstall: `node -e ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`)}`,
      },
    }),
  );
  await source.write("cli.js", "// Never executed.\n");
  await execa("npm", ["pack", "--ignore-scripts"], { cwd: source.root });
  return join(source.root, "zedbee-0.0.1.tgz");
}

// A fake manager accepts any option, so only the real ones show a refused one.
describe.each([
  ["npm", false],
  ["pnpm", false],
  ["pnpm", true],
  ["yarn", false],
  ["yarn", true],
  ["bun", false],
] as const)(
  "the installed %s (workspace root: %s)",
  (manager, workspaceRoot) => {
    it("adds the package without running its scripts", async (context) => {
      if (installed.get(manager) !== true) context.skip();
      const repo = await createGitRepository("zedbee-real-manager-");
      await repo.write(
        "package.json",
        JSON.stringify({
          name: "app",
          private: true,
          // A version that does not exist, which must not be fetched.
          ...(manager === "pnpm" ? { packageManager: "pnpm@10.99.99" } : {}),
          ...(workspaceRoot ? { workspaces: ["packages/*"] } : {}),
        }),
      );
      await repo.write("packages/a/package.json", '{"name":"a"}');
      if (workspaceRoot)
        await repo.write("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
      const tarball = await packedPackage(join(repo.root, "SCRIPT_RAN"));

      await installDependency(
        { manager, cwd: repo.root, packageSpec: PACKAGE_SPEC, workspaceRoot },
        async (command, args, { cwd, env, extendEnv }) =>
          execa(
            command,
            args.map((arg) => (arg === PACKAGE_SPEC ? tarball : arg)),
            { cwd, env, extendEnv },
          ),
      );

      const manifest = JSON.parse(await repo.read("package.json")) as {
        devDependencies?: Record<string, string>;
      };
      expect(Object.keys(manifest.devDependencies ?? {})).toEqual(["zedbee"]);
      expect(await readdir(repo.root)).not.toContain("SCRIPT_RAN");
    });
  },
);
