import { constants } from "node:fs";

type ImportOriginal = <T>() => Promise<T>;

/** UUIDs that the next report writes receive, in order. */
export const uuidControl = { values: [] as string[] };

/** Failures a test injects into report file operations, keyed by path. */
export const filesystemControl = {
  lstatFailures: new Map<string, string>(),
  unlinkFailures: new Map<string, string>(),
  disappearBeforeUnlink: new Set<string>(),
  rejectNumericDirectoryOpen: false,
};

export function resetStoreMocks(): void {
  uuidControl.values.length = 0;
  filesystemControl.lstatFailures.clear();
  filesystemControl.unlinkFailures.clear();
  filesystemControl.disappearBeforeUnlink.clear();
  filesystemControl.rejectNumericDirectoryOpen = false;
}

/** The `node:crypto` mock factory for temporary report store tests. */
export async function mockStoreCrypto(importOriginal: ImportOriginal) {
  const original = await importOriginal<typeof import("node:crypto")>();
  return {
    ...original,
    randomUUID: () => uuidControl.values.shift() ?? original.randomUUID(),
  };
}

/** The `node:fs/promises` mock factory for temporary report store tests. */
export async function mockStoreFilesystem(importOriginal: ImportOriginal) {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    async open(...args: Parameters<typeof original.open>) {
      if (
        filesystemControl.rejectNumericDirectoryOpen &&
        typeof args[1] === "number" &&
        (args[1] & constants.O_DIRECTORY) !== 0
      ) {
        throw Object.assign(new Error("Injected Windows directory failure"), {
          code: "EPERM",
        });
      }
      return original.open(...args);
    },
    async unlink(path: Parameters<typeof original.unlink>[0]) {
      if (filesystemControl.disappearBeforeUnlink.delete(String(path))) {
        await original.unlink(path);
      }
      const code = filesystemControl.unlinkFailures.get(String(path));
      if (code)
        throw Object.assign(new Error("Injected unlink failure"), { code });
      await original.unlink(path);
    },
    async lstat(
      path: Parameters<typeof original.lstat>[0],
      options?: Parameters<typeof original.lstat>[1],
    ) {
      const key = String(path);
      const code = filesystemControl.lstatFailures.get(key);
      if (code !== undefined) {
        filesystemControl.lstatFailures.delete(key);
        throw Object.assign(new Error(`Injected lstat failure: ${code}`), {
          code,
        });
      }
      return original.lstat(path, options as never);
    },
  };
}
