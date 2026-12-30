import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inject } from "vitest";

interface Outcome<T> {
  readonly value?: T;
  readonly error?: string;
}

async function readJson<T>(path: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Other processes see either no file or the whole file. */
async function writeWhole(path: string, value: unknown): Promise<void> {
  await writeFile(`${path}.partial`, JSON.stringify(value));
  await rename(`${path}.partial`, path);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Runs expensive setup once for the whole test run, whichever test file asks
 * first. Later files, in any worker, wait for that result and reuse it. The
 * directory belongs to the run and global teardown removes it, so tests must
 * treat its contents as read-only. The result must survive JSON.
 */
export async function oncePerRun<T>(
  name: string,
  create: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = join(inject("sharedRunDirectory"), name);
  const outcomePath = join(directory, "outcome.json");
  const ownerPath = join(directory, "owner.json");
  const claimed = await mkdir(directory).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return false;
      throw error;
    },
  );
  if (claimed) {
    await writeWhole(ownerPath, process.pid);
    const contents = join(directory, "contents");
    await mkdir(contents);
    try {
      const value = await create(contents);
      await writeWhole(outcomePath, { value } satisfies Outcome<T>);
      return value;
    } catch (error) {
      await writeWhole(outcomePath, {
        error: String(error),
      } satisfies Outcome<T>);
      throw error;
    }
  }
  for (;;) {
    // Read the owner first: one that finished and exited has left an outcome.
    const owner = await readJson<number>(ownerPath);
    const ownerRunning = owner === undefined || isRunning(owner);
    const outcome = await readJson<Outcome<T>>(outcomePath);
    if (outcome?.error !== undefined)
      throw new Error(`Shared test setup "${name}" failed: ${outcome.error}`);
    if (outcome !== undefined) return outcome.value as T;
    if (!ownerRunning)
      throw new Error(`Shared test setup "${name}" stopped before finishing.`);
    await delay(100);
  }
}
