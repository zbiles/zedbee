// Installs a linked worktree's packages the first time Swarm runs there.
// Node built-ins only: this runs before any package in the worktree exists.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { delimiter, dirname, join, posix, resolve } from "node:path";
import { InstallRecord } from "./install-record.mjs";

const INSTALL_DEADLINE_MS = 10 * 60_000;
const FAILURE_OUTPUT_CHARACTERS = 2_000;

/** Bun loses downloads, and then fails, when it runs many at once. */
const BUN_INSTALL = [
  "bun",
  "install",
  "--frozen-lockfile",
  "--network-concurrency=8",
];

const NPM_INSTALL = [
  "npm",
  "ci",
  "--prefer-offline",
  "--no-audit",
  "--no-fund",
];

/** Lockfile name to the command that installs exactly what it records. When a
 * folder has several, the first counts, as in `zedbee init`. npm's come last,
 * because a stray `npm install` leaves one beside another manager's. */
const INSTALLERS = {
  "pnpm-lock.yaml": [
    "pnpm",
    "install",
    "--frozen-lockfile",
    "--prefer-offline",
  ],
  "yarn.lock": ["yarn", "install", "--frozen-lockfile", "--prefer-offline"],
  "bun.lock": BUN_INSTALL,
  "bun.lockb": BUN_INSTALL,
  "package-lock.json": NPM_INSTALL,
  "npm-shrinkwrap.json": NPM_INSTALL,
};

/** Git exports these to hooks; an install must not inherit the open commit. */
const COMMIT_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
];

function installEnvironment(source) {
  const env = { ...source };
  for (const name of [...COMMIT_VARIABLES, "NODE_ENV"]) delete env[name];
  const pathKey =
    Object.keys(env).find((key) => key.toLowerCase() === "path") ?? "PATH";
  // A prepare script that commits or scans must not wait for its own install.
  env.ZEDBEE_WORKTREE_INSTALL = "off";
  // Hook managers put node_modules/.bin first; the package manager must be real.
  env[pathKey] = (env[pathKey] ?? "")
    .split(delimiter)
    .filter((entry) => !/[\\/]node_modules[\\/]\.bin[\\/]?$/u.test(entry))
    .join(delimiter);
  return env;
}

/** The checkout containing `cwd`, and Git's private folder if it is linked. */
export function linkedWorktree(cwd) {
  for (let root = resolve(cwd); ; root = dirname(root)) {
    const entry = lstatSync(join(root, ".git"), { throwIfNoEntry: false });
    if (entry?.isDirectory()) return undefined;
    if (entry?.isFile()) {
      const link = /^gitdir: (.+)$/mu.exec(
        readFileSync(join(root, ".git"), "utf8"),
      )?.[1];
      if (link === undefined) return undefined;
      const gitDirectory = resolve(root, link.trim());
      // Submodules also use a .git file, but only worktrees have a commondir.
      return existsSync(join(gitDirectory, "commondir"))
        ? { root, gitDirectory }
        : undefined;
    }
    if (dirname(root) === root) return undefined;
  }
}

function git(root, args, env) {
  const result = spawnSync("git", args, {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout : "";
}

function otherCheckouts(root, env) {
  return git(root, ["worktree", "list", "--porcelain", "-z"], env)
    .split("\0")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length))
    .filter((path) => path !== root);
}

/** The package manager that a folder's package.json names, if it does. */
function declaredManager(folder) {
  try {
    const { packageManager, devEngines } = JSON.parse(
      readFileSync(join(folder, "package.json"), "utf8"),
    );
    return packageManager?.split("@")[0] ?? devEngines?.packageManager?.name;
  } catch {
    return undefined;
  }
}

/** Folder to lockfile, for every install the repository tracks. */
function trackedInstalls(root, env) {
  const names = Object.keys(INSTALLERS);
  const tracked = git(
    root,
    ["ls-files", "-z", "--", ...names.map((name) => `:(glob)**/${name}`)],
    env,
  )
    .split("\0")
    .filter(Boolean);
  const lockfiles = new Set(tracked);
  return new Map(
    [...new Set(tracked.map((path) => posix.dirname(path)))].map((folder) => {
      const found = names.filter((name) =>
        lockfiles.has(posix.join(folder, name)),
      );
      const declared =
        found.length > 1 ? declaredManager(join(root, folder)) : undefined;
      return [
        folder,
        found.find((name) => INSTALLERS[name][0] === declared) ?? found[0],
      ];
    }),
  );
}

/**
 * Folders another checkout of this repository has installed and this one has
 * not. Matching an existing install is what makes running it here expected.
 */
function missingFolders(root, installs, env) {
  const absent = [...installs.keys()].filter(
    (folder) => !existsSync(join(root, folder, "node_modules")),
  );
  if (absent.length === 0) return [];
  const checkouts = otherCheckouts(root, env);
  return absent.filter((folder) => {
    // npm marks what it installed. Without the mark, its lockfile is a leftover
    // in a folder that another manager installed from the root.
    const isNpm = INSTALLERS[installs.get(folder)][0] === "npm";
    const installed = isNpm
      ? "node_modules/.package-lock.json"
      : "node_modules";
    return checkouts.some((checkout) =>
      existsSync(join(checkout, folder, installed)),
    );
  });
}

function installCommand(root, folder, lockfile) {
  const [manager, ...args] = INSTALLERS[lockfile];
  const modernYarn =
    lockfile === "yarn.lock" &&
    readFileSync(join(root, folder, lockfile), "utf8").includes("__metadata:");
  return modernYarn ? ["yarn", "install", "--immutable"] : [manager, ...args];
}

async function install(root, folder, { lockfile, env, onStarted }) {
  const [manager, ...args] = installCommand(root, folder, lockfile);
  const child = spawn(manager, args, {
    cwd: join(root, folder),
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    // npm, pnpm and yarn are .cmd files on Windows. Every argument is fixed.
    shell: process.platform === "win32",
    timeout: INSTALL_DEADLINE_MS,
  });
  if (child.pid !== undefined) onStarted(child.pid);
  let output = "";
  const collect = (chunk) => {
    output = (output + chunk).slice(-FAILURE_OUTPUT_CHARACTERS);
  };
  child.stdout.setEncoding("utf8").on("data", collect);
  child.stderr.setEncoding("utf8").on("data", collect);
  const stop = () => child.kill();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    const code = await new Promise((done, fail) => {
      child.once("error", fail);
      child.once("close", done);
    });
    if (code !== 0) throw new Error(output.trim() || `${manager} failed.`);
  } catch (error) {
    throw new Error(
      `Swarm could not install this worktree's packages. Run "${[manager, ...args].join(" ")}" in ${folder}, or set ZEDBEE_WORKTREE_INSTALL=off to manage packages yourself.\n${error.message}`,
    );
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}

async function installFolders(
  root,
  folders,
  { installs, env, record, report },
) {
  const started = Date.now();
  report(
    `Swarm is installing this new worktree's packages (${folders.join(", ")}).`,
  );
  const remaining = [...folders];
  try {
    while (remaining.length > 0) {
      const folder = remaining[0];
      await install(root, folder, {
        lockfile: installs.get(folder),
        env,
        onStarted: (pid) => record.installing(remaining, pid),
      });
      remaining.shift();
    }
  } catch (error) {
    record.failed(remaining);
    throw error;
  }
  record.finished();
  report(
    `Packages installed in ${Math.round((Date.now() - started) / 1000)}s.`,
  );
}

/**
 * Gives a new linked worktree the packages its sibling checkouts already have.
 * Main checkouts, CI, and ZEDBEE_WORKTREE_INSTALL=off are left alone. Resolves
 * to the folders it installed.
 */
export async function installWorktreePackages(
  cwd,
  { env: source = process.env, report = () => {} } = {},
) {
  if (source.CI || source.ZEDBEE_WORKTREE_INSTALL === "off") return [];
  const worktree = linkedWorktree(cwd);
  if (worktree === undefined) return [];
  const { root, gitDirectory } = worktree;
  const env = installEnvironment(source);
  const record = new InstallRecord(gitDirectory, INSTALL_DEADLINE_MS);
  for (;;) {
    const left = await record.settled(() =>
      report("Waiting for this worktree's packages to finish installing."),
    );
    const installs = trackedInstalls(root, env);
    const folders = [
      ...new Set([
        ...record
          .unfinished(root, left)
          .filter((folder) => installs.has(folder)),
        ...missingFolders(root, installs, env),
      ]),
    ];
    if (folders.length === 0) {
      if (left !== undefined) record.finished();
      return [];
    }
    if (!record.claim(folders)) continue;
    await installFolders(root, folders, { installs, env, record, report });
    return folders;
  }
}
