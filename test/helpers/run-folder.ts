import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Short, because Unix limits a socket path to about 100 characters.
const PREFIX = "zbtest-";
const RUN_FOLDER = /^zbtest-(\d+)-/u;

const remove = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // The process exists but belongs to someone else.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** macOS's own temporary folder leaves too little of that room for nesting. */
export const runFolderParent = () =>
  process.platform === "darwin" ? "/tmp" : tmpdir();

/** Removes what stopped test runs left in the temporary folder. */
export async function removeAbandonedRunFolders(parent: string): Promise<void> {
  const abandoned = (await readdir(parent)).filter((name) => {
    const pid = RUN_FOLDER.exec(name)?.[1];
    return pid !== undefined && !isRunning(Number(pid));
  });
  await Promise.all(abandoned.map((name) => remove(join(parent, name))));
}

/**
 * Makes one folder the temporary folder of this process and every process it
 * starts. Returns the step that restores the old one and removes the folder.
 */
export async function useRunFolder(
  parent: string,
): Promise<() => Promise<void>> {
  const folder = await mkdtemp(join(parent, `${PREFIX}${process.pid}-`));
  const names = ["TMPDIR", "TMP", "TEMP"] as const;
  const before = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) process.env[name] = folder;
  return async () => {
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await remove(folder);
  };
}
