import { basename } from "node:path";

type FileSystem = typeof import("node:fs/promises");

/** Failures a test injects into snapshot file operations. */
export const snapshotRootFailure = {
  failCanonicalization: false,
  failBlobWrite: false,
  failTargetDirectoryCreation: false,
  temporaryParent: "",
};

export function resetSnapshotFilesystem(): void {
  snapshotRootFailure.failCanonicalization = false;
  snapshotRootFailure.failBlobWrite = false;
  snapshotRootFailure.failTargetDirectoryCreation = false;
}

/** The `node:fs/promises` mock factory for snapshot construction tests. */
export async function mockSnapshotFilesystem(
  importOriginal: <T>() => Promise<T>,
) {
  const actual = await importOriginal<FileSystem>();
  return {
    ...actual,
    async mkdtemp(...args: Parameters<typeof actual.mkdtemp>) {
      const created = await actual.mkdtemp(...args);
      snapshotRootFailure.temporaryParent = created;
      return created;
    },
    async mkdir(...args: Parameters<typeof actual.mkdir>) {
      if (
        snapshotRootFailure.failTargetDirectoryCreation &&
        basename(String(args[0])) === "target" &&
        String(args[0]).includes("zedbee-snapshot-")
      ) {
        throw new Error("target directory creation failed");
      }
      return actual.mkdir(...args);
    },
    async open(...args: Parameters<typeof actual.open>) {
      const handle = await actual.open(...args);
      if (
        !snapshotRootFailure.failBlobWrite ||
        !String(args[0]).includes("zedbee-snapshot-")
      ) {
        return handle;
      }
      return new Proxy(handle, {
        get(target, property) {
          if (property === "write") {
            return async () => {
              throw new Error("snapshot destination write failed");
            };
          }
          const value = Reflect.get(target, property, target) as unknown;
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
    },
    async realpath(path: Parameters<typeof actual.realpath>[0]) {
      if (
        snapshotRootFailure.failCanonicalization &&
        path === snapshotRootFailure.temporaryParent
      ) {
        throw new Error("canonicalization failed");
      }
      return actual.realpath(path);
    },
  };
}
