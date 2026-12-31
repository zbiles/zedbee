import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { openWithoutFollowing } from "../../../core/project/open-contained-file.js";
import { readBoundedBytes } from "../../../core/project/read-contained-bytes.js";
import { unsafeTarget } from "./change-targets.js";

interface InitWriteOwnership {
  readonly bytes: Buffer;
  readonly device: bigint;
  readonly inode: bigint;
  readonly mode: bigint;
}

function matchesWrite(
  state: {
    dev: bigint;
    ino: bigint;
    mode: bigint;
    size: bigint;
    isFile(): boolean;
  },
  written: InitWriteOwnership,
): boolean {
  return (
    state.isFile() &&
    state.dev === written.device &&
    state.ino === written.inode &&
    (BigInt(state.mode) & 0o7777n) === written.mode &&
    BigInt(state.size) === BigInt(written.bytes.length)
  );
}

async function assertOwned(
  path: string,
  written: InitWriteOwnership,
): Promise<void> {
  if ((await realpath(dirname(path))) !== dirname(path)) throw unsafeTarget();
  if (!matchesWrite(await lstat(path, { bigint: true }), written))
    throw unsafeTarget();
  const handle = await openWithoutFollowing(path);
  try {
    const state = await handle.stat({ bigint: true });
    if (!matchesWrite(state, written)) throw unsafeTarget();
    const bytes = await readBoundedBytes(handle, path, written.bytes.length);
    if (
      !bytes.equals(written.bytes) ||
      !matchesWrite(await lstat(path, { bigint: true }), written)
    )
      throw unsafeTarget();
  } finally {
    await handle.close();
  }
}

/** Deletes a file, but only while it still holds exactly what was written. */
export async function removeOwned(
  path: string,
  written: InitWriteOwnership,
): Promise<void> {
  await assertOwned(path, written);
  await unlink(path);
}

export async function atomicReplace(
  path: string,
  contents: string,
  mode: number,
  expectedOwnership?: InitWriteOwnership,
): Promise<InitWriteOwnership> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true });
  const canonicalParent = await realpath(parent);
  if (canonicalParent !== parent) throw unsafeTarget();
  const temporary = resolve(
    parent,
    `.zedbee-init-${process.pid}-${randomUUID()}.tmp`,
  );
  const handle = await open(temporary, "wx", 0o600);
  const bytes = Buffer.from(contents, "utf8");
  let renamed = false;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.chmod(mode);
    const written = await handle.stat({ bigint: true });
    await handle.close();
    if (expectedOwnership !== undefined)
      await assertOwned(path, expectedOwnership);
    await rename(temporary, path);
    renamed = true;
    return {
      bytes,
      device: written.dev,
      inode: written.ino,
      mode: written.mode & 0o7777n,
    };
  } finally {
    await handle.close().catch(() => undefined);
    if (!renamed) await unlink(temporary).catch(() => undefined);
  }
}
