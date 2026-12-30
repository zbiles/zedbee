// Installs a linked worktree's packages the first time Swarm runs there.
// Node built-ins only: this runs before any package in the worktree exists.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const INSTALL_DEADLINE_MS = 10 * 60_000;
const OTHER_INSTALL_POLL_MS = 250;
const FAILURE_OUTPUT_CHARACTERS = 2_000;

/** Lockfile name to the command that installs exactly what it records. */
const INSTALLERS = {
  "package-lock.json": [
    "npm",
    "ci",
    "--prefer-offline",
    "--no-audit",
    "--no-fund",
  ],
  "npm-shrinkwrap.json": [
    "npm",
    "ci",
    "--prefer-offline",
    "--no-audit",
    "--no-fund",
  ],
  "pnpm-lock.yaml": [
    "pnpm",
    "install",
    "--frozen-lockfile",
    "--prefer-offline",
  ],
  "yarn.lock": ["yarn", "install", "--frozen-lockfile", "--prefer-offline"],
  "bun.lock": ["bun", "install", "--frozen-lockfile"],
  "bun.lockb": ["bun", "install", "--frozen-lockfile"],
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

/** Folder to lockfile, for every install the repository tracks. */
function trackedInstalls(root, env) {
  const names = Object.keys(INSTALLERS);
  const tracked = git(
    root,
    ["ls-files", "-z", "--", ...names.map((name) => `:(glob)**/${name}`)],
    env,
  );
  const installs = new Map();
  for (const path of tracked.split("\0").filter(Boolean)) {
    const folder = path.includes("/")
      ? path.slice(0, path.lastIndexOf("/"))
      : ".";
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!installs.has(folder)) installs.set(folder, name);
  }
  return installs;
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
  return absent.filter((folder) =>
    checkouts.some((checkout) =>
      existsSync(join(checkout, folder, "node_modules")),
    ),
  );
}

function processIsRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Records an install in progress, so a second command waits for the first. */
class InstallRecord {
  constructor(gitDirectory) {
    this.path = join(gitDirectory, "zedbee-install.json");
  }

  read() {
    try {
      return JSON.parse(readFileSync(this.path, "utf8"));
    } catch (error) {
      return error.code === "ENOENT" ? undefined : { pid: 0, folders: [] };
    }
  }

  /** Resolves to the folders an interrupted or failed install left behind. */
  async unfinished() {
    const deadline = Date.now() + INSTALL_DEADLINE_MS;
    for (;;) {
      const record = this.read();
      if (record === undefined) return [];
      if (!(record.pid > 0 && processIsRunning(record.pid)))
        return record.folders;
      if (Date.now() > deadline)
        throw new Error("Another package install in this worktree is stuck.");
      await delay(OTHER_INSTALL_POLL_MS);
    }
  }

  claim(folders) {
    const contents = JSON.stringify({ pid: process.pid, folders });
    const previous = this.read();
    if (previous !== undefined) {
      if (previous.pid > 0 && processIsRunning(previous.pid)) return false;
      this.finished();
    }
    try {
      writeFileSync(this.path, contents, { flag: "wx" });
      return true;
    } catch (error) {
      if (error.code === "EEXIST") return false;
      throw error;
    }
  }

  failed(folders) {
    writeFileSync(this.path, JSON.stringify({ pid: 0, folders }));
  }

  finished() {
    rmSync(this.path, { force: true });
  }
}

function installCommand(root, folder, lockfile) {
  const [manager, ...args] = INSTALLERS[lockfile];
  const modernYarn =
    lockfile === "yarn.lock" &&
    readFileSync(join(root, folder, lockfile), "utf8").includes("__metadata:");
  return modernYarn ? ["yarn", "install", "--immutable"] : [manager, ...args];
}

async function install(root, folder, lockfile, env) {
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
      `Swarm could not install this worktree's packages. Run "${[manager, ...args].join(" ")}" in ${folder}.\n${error.message}`,
    );
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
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
  const record = new InstallRecord(gitDirectory);
  for (;;) {
    const unfinished = await record.unfinished();
    const installs = trackedInstalls(root, env);
    const folders = [
      ...new Set([
        ...unfinished.filter((folder) => installs.has(folder)),
        ...missingFolders(root, installs, env),
      ]),
    ];
    if (folders.length === 0) {
      if (unfinished.length > 0) record.finished();
      return [];
    }
    if (!record.claim(folders)) continue;
    const started = Date.now();
    report(
      `Swarm is installing this new worktree's packages (${folders.join(", ")}).`,
    );
    try {
      for (const folder of folders)
        await install(root, folder, installs.get(folder), env);
    } catch (error) {
      record.failed(folders);
      throw error;
    }
    record.finished();
    report(
      `Packages installed in ${Math.round((Date.now() - started) / 1000)}s.`,
    );
    return folders;
  }
}
