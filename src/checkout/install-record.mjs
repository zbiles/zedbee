// Records a package install in a worktree's private Git folder, so commands
// that start together share it and an unfinished one is noticed later.
import {
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const POLL_MS = 250;

/** Files package managers write last; newer than the record means finished. */
const COMPLETION_FILES = [
  ".package-lock.json",
  ".modules.yaml",
  ".yarn-integrity",
  ".yarn-state.yml",
];

function modifiedAt(path) {
  return statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
}

function processIsRunning(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function readRecord(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return undefined;
    return { folders: [], pids: [], at: 0, failed: true };
  }
}

export class InstallRecord {
  constructor(gitDirectory, deadlineMs) {
    this.path = join(gitDirectory, "zedbee-install.json");
    this.deadlineMs = deadlineMs;
  }

  /** Old records do not count: another program may have reused the process id. */
  isActive(record) {
    return (
      !record.failed &&
      Date.now() - record.at < this.deadlineMs &&
      record.pids.some(processIsRunning)
    );
  }

  /** Resolves, once nothing is installing, to the record left behind if any. */
  async settled(reportWaiting) {
    let waiting = false;
    for (;;) {
      const record = readRecord(this.path);
      if (record === undefined || !this.isActive(record)) return record;
      if (!waiting) reportWaiting();
      waiting = true;
      await new Promise((done) => setTimeout(done, POLL_MS));
    }
  }

  /** The recorded folders nobody has finished by hand since. */
  unfinished(root, record) {
    if (record === undefined) return [];
    return record.folders.filter((folder) => {
      const modules = join(root, folder, "node_modules");
      const finished = [
        ...COMPLETION_FILES.map((name) => join(modules, name)),
        // A failed manager has stopped, so any later change is someone else's.
        ...(record.failed ? [modules] : []),
      ];
      return !finished.some((path) => modifiedAt(path) > record.at);
    });
  }

  /** False when another command claimed the install first. */
  claim(folders) {
    const own = `${this.path}.${process.pid}`;
    const stale = `${own}.stale`;
    try {
      if (readRecord(this.path) !== undefined) {
        renameSync(this.path, stale);
        if (this.isActive(readRecord(stale))) {
          linkSync(stale, this.path);
          return false;
        }
      }
      writeFileSync(own, this.contents(folders));
      // Unlike a rename, a link fails if another command's record is there.
      linkSync(own, this.path);
      return true;
    } catch (error) {
      if (error.code === "EEXIST" || error.code === "ENOENT") return false;
      throw error;
    } finally {
      rmSync(own, { force: true });
      rmSync(stale, { force: true });
    }
  }

  contents(folders, { installer, failed = false } = {}) {
    const pids = [process.pid, installer].filter((pid) => pid !== undefined);
    return JSON.stringify({ folders, pids, at: Date.now(), failed });
  }

  write(folders, state) {
    const next = `${this.path}.${process.pid}`;
    writeFileSync(next, this.contents(folders, state));
    renameSync(next, this.path);
  }

  /** `installer` keeps others waiting even if this process is killed. */
  installing(folders, installer) {
    this.write(folders, { installer });
  }

  failed(folders) {
    this.write(folders, { failed: true });
  }

  finished() {
    rmSync(this.path, { force: true });
  }
}
