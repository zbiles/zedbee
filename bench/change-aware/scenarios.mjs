import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** Each scenario stages one change; blocked ones introduce a type error. */
export const SCENARIOS = [
  {
    name: "python",
    outcome: "pass",
    change: ({ write }) => write("app.py", "value = 2\n"),
  },
  {
    name: "ignore-and-untrack",
    outcome: "pass",
    async change({ write, git }) {
      await write(".gitignore", "node_modules/\n.cache/\n");
      git("rm", "--cached", "README.md");
    },
  },
  {
    name: "markdown-delete",
    outcome: "pass",
    change: ({ git }) => git("rm", "README.md"),
  },
  {
    name: "markdown-edit",
    outcome: "pass",
    change: ({ write }) => write("README.md", "An edited document.\n"),
  },
  {
    name: "type-regression",
    outcome: "blocked",
    change: ({ write }) =>
      write("src/value.ts", 'export const value: number = "wrong";\n'),
  },
  {
    name: "large-source",
    outcome: "blocked",
    prepare: writeLargeWorkspaces,
    change: ({ write }) =>
      write("web/src/item-0.ts", 'export const item0: number = "wrong";\n'),
  },
];

const STRICT_CONFIG = {
  compilerOptions: { strict: true, types: [] },
  include: ["src"],
};

async function writeLargeWorkspaces({ write }) {
  for (const workspace of ["web", "extension", "e2e"]) {
    await write(
      `${workspace}/package.json`,
      JSON.stringify({ name: `bench-${workspace}`, private: true }),
    );
    await write(`${workspace}/tsconfig.json`, JSON.stringify(STRICT_CONFIG));
    for (let i = 0; i < 100; i++)
      await write(
        `${workspace}/src/item-${i}.ts`,
        `export const item${i}: number = ${i};\n`,
      );
  }
}

async function writeBaseline({ write, git }, scenario) {
  git("init", "-q");
  git("config", "user.name", "Swarm benchmark");
  git("config", "user.email", "benchmark@example.invalid");
  git("config", "core.hooksPath", "/dev/null");
  await write("package.json", '{"name":"benchmark","private":true}\n');
  await write("tsconfig.json", `${JSON.stringify(STRICT_CONFIG)}\n`);
  await write("src/value.ts", "export const value: number = 1;\n");
  await write(".gitignore", "node_modules/\n");
  await write("README.md", "A document.\n");
  await write("app.py", "value = 1\n");
  await scenario.prepare?.({ write });
  git("add", ".");
  git("commit", "-qm", "baseline");
}

/** A second worktree with the same staged change, for concurrent scans. */
function addPeerWorktree(git, peer) {
  git("worktree", "add", "--detach", peer, "HEAD");
  execFileSync("git", ["apply", "--index"], {
    cwd: peer,
    input: git("diff", "--cached", "--binary"),
    stdio: ["pipe", "pipe", "pipe"],
  });
  return peer;
}

/** Stage a scenario's change and return the checkouts to scan together. */
export async function createScenarioCheckouts(base, scenario, parallelScans) {
  const root = join(base, scenario.name);
  await mkdir(root);
  const git = (...args) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  const write = async (path, text) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  await writeBaseline({ write, git }, scenario);
  await scenario.change({ write, git });
  git("add", "-u");
  return parallelScans === 2
    ? [root, addPeerWorktree(git, join(base, `${scenario.name}-peer`))]
    : [root];
}
