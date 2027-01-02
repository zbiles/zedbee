import { execa } from "execa";
import { realpath } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { inspectRepository } from "#src/core/project/inspect-repository.js";
import { prepareGithubWorkflow } from "#src/features/init/data/github-workflow.js";
import { createGitRepository } from "#test/helpers/git-repository.js";

const NPM_LOCK = '{"lockfileVersion":3,"packages":{}}\n';
const PNPM_LOCK = "lockfileVersion: '9.0'\n";
const PINNED_PNPM_LOCK = `---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies: {}
    packageManagerDependencies:
      '@pnpm/exe':
        specifier: 12.4.2
        version: 12.4.2
      pnpm:
        specifier: 12.4.2
        version: 12.4.2

---
${PNPM_LOCK}`;

async function project(
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  const repo = await createGitRepository("zedbee-workflow-installs-");
  await repo.write(
    "package.json",
    JSON.stringify({ name: "fixture", private: true, ...manifest }),
  );
  for (const [path, contents] of Object.entries(files))
    await repo.write(path, contents);
  return repo;
}

interface WorkflowStep {
  readonly run?: string;
  readonly "working-directory"?: string;
}

async function workflow(root: string) {
  const { change, message } = await prepareGithubWorkflow(
    root,
    await inspectRepository(root),
  );
  if (change === undefined) return { message };
  const { jobs } = parse(change.after) as {
    jobs: { scan: { steps: readonly WorkflowStep[] } };
  };
  return {
    run: jobs.scan.steps.find((step) => step["working-directory"] === ".")?.run,
  };
}

const tool = (name: string) => `--package=${name} -- `;
const engine = (name: string, version?: string) => ({
  devEngines: { packageManager: { name, version } },
});

describe("how the GitHub workflow installs a project", () => {
  it.each([
    ["an exact devEngines version", engine("pnpm", "12.4.2"), PNPM_LOCK],
    ["the version in the lockfile", {}, PINNED_PNPM_LOCK],
    ["a wide devEngines range", engine("pnpm", ">=12 <13"), PINNED_PNPM_LOCK],
  ])("uses the project's pnpm, from %s", async (_from, manifest, lockfile) => {
    const { root } = await project(manifest, { "pnpm-lock.yaml": lockfile });
    expect((await workflow(root)).run).toContain(tool("pnpm@12.4.2"));
  });

  it("leaves the checksum out of the package manager's version", async () => {
    const { root } = await project(
      { packageManager: "pnpm@12.4.2+sha512.abc" },
      { "pnpm-lock.yaml": PNPM_LOCK },
    );
    expect((await workflow(root)).run).toContain(tool("pnpm@12.4.2"));
  });

  it("skips install scripts the way Yarn 2 spells it", async () => {
    const { root } = await project(
      { packageManager: "yarn@2.4.3" },
      { "yarn.lock": "__metadata:\n  version: 4\n" },
    );
    expect((await workflow(root)).run).toContain(
      `${tool("@yarnpkg/cli-dist@2.4.3")}yarn install --immutable --skip-builds`,
    );
  });

  it("installs a folder that another folder's workspaces cannot include", async () => {
    const { root } = await project(
      {},
      {
        "tools/package.json": '{"name":"tools","workspaces":["**"]}',
        "tools/package-lock.json": NPM_LOCK,
        "web/package.json": '{"name":"web","dependencies":{"left-pad":"1"}}',
      },
    );
    const { change } = await prepareGithubWorkflow(
      root,
      await inspectRepository(root),
    );
    expect(change?.after).toContain("working-directory: web");
  });

  it.skipIf(process.platform === "win32")(
    "refuses a folder name that would break the workflow file",
    async () => {
      const { root } = await project(
        {},
        {
          "we\nb/package.json": '{"name":"web"}',
          "we\nb/package-lock.json": NPM_LOCK,
        },
      );
      const inspection = await inspectRepository(root);
      expect((await prepareGithubWorkflow(root, inspection)).message).toContain(
        "cannot be written safely",
      );
    },
  );

  it("keeps a simple devEngines range", async () => {
    const { root } = await project(engine("yarn", "^4.9"), {
      "yarn.lock": "__metadata:\n  version: 8\n",
    });
    expect((await workflow(root)).run).toContain(
      `${tool("@yarnpkg/cli-dist@^4.9")}yarn install --immutable --mode=skip-build`,
    );
  });

  it("never writes other devEngines text into a command", async () => {
    const { root } = await project(engine("npm", "$(touch x)"), {
      "package-lock.json": NPM_LOCK,
    });
    expect((await workflow(root)).run).toBe("npm ci --ignore-scripts");
  });

  it.each([
    ["pnpm-lock.yaml", PNPM_LOCK, "pnpm install --frozen-lockfile"],
    ["yarn.lock", "# yarn lockfile v1\n", "yarn install --frozen-lockfile"],
    ["bun.lock", '{"lockfileVersion":2}\n', "bun install --frozen-lockfile"],
  ])("ignores an npm lockfile beside %s", async (name, contents, command) => {
    const { root } = await project(
      {},
      { [name]: contents, "package-lock.json": NPM_LOCK },
    );
    expect((await workflow(root)).run).toContain(command);
  });

  it("goes by the declared manager when several lockfiles are present", async () => {
    const files = {
      "package-lock.json": NPM_LOCK,
      "pnpm-lock.yaml": PNPM_LOCK,
      "yarn.lock": "# yarn lockfile v1\n",
    };
    const declared = await project({ packageManager: "npm@11.0.0" }, files);
    expect((await workflow(declared.root)).run).toContain("npm ci");
    const undeclared = await project({}, files);
    expect((await workflow(undeclared.root)).message).toBe(
      'There are lockfiles from pnpm and yarn in the repository root. Keep one, or name the package manager in "packageManager" in its package.json. Then add the GitHub workflow.',
    );
  });

  it("says when a declared version is not exact", async () => {
    const { root } = await project(
      { packageManager: "pnpm@10" },
      { "pnpm-lock.yaml": PNPM_LOCK },
    );
    expect((await workflow(root)).message).toBe(
      '"packageManager" in the package.json of the repository root needs an exact version, such as pnpm@1.2.3. Then add the GitHub workflow.',
    );
  });

  // npm itself refuses to run inside a project that names another manager.
  it.runIf(process.platform !== "win32")(
    "runs in a project whose devEngines names another manager",
    async () => {
      const { root } = await project(engine("pnpm", "12.4.2"), {
        "pnpm-lock.yaml": PNPM_LOCK,
      });
      const standIn = await project({
        name: "pnpm",
        version: "12.4.2",
        bin: { pnpm: "cli.js" },
      });
      await standIn.write(
        "cli.js",
        "#!/usr/bin/env node\nconsole.log(process.cwd(), ...process.argv.slice(2));\n",
      );
      const temporary = await createGitRepository("zedbee-runner-temp-");
      const { run } = await workflow(root);
      const { stdout } = await execa(
        "bash",
        ["-c", run!.replace("pnpm@12.4.2", standIn.root)],
        { cwd: root, env: { RUNNER_TEMP: temporary.root } },
      );
      expect(stdout).toBe(
        `${await realpath(root)} install --frozen-lockfile --ignore-scripts`,
      );
    },
  );
});
