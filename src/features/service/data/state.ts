import { hasOnlyFields } from "../../../shared/is-record.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { openKernelFileLease } from "../../../core/platform/kernel-lease.js";
import { constants, type BigIntStats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { dirname, isAbsolute, join, parse } from "node:path";
import { randomBytes } from "node:crypto";
import { SHA256_HEX } from "../../../shared/sha256.js";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";

export interface ServiceRecord {
  readonly version: 1;
  readonly identity: string;
  readonly instance: string;
  readonly secret: string;
}

export interface StateLease {
  acquire(): boolean;
  close(): Promise<void>;
}

/** Only a verified Windows I/O lease's unlink may be deferred to its client. */
export class LeaseRemovalDeferredError extends ServiceUnavailableError {
  constructor() {
    super();
    this.name = "LeaseRemovalDeferredError";
  }
}

/** Another process replaced or removed the file while it was being checked. */
class StateFileChangedError extends ServiceUnavailableError {}

/** Remove an I/O lease; a surviving Windows client may own its removal instead. */
export async function removeLeaseUnlessDeferred(
  state: Pick<ServiceState, "removeLease">,
  id: string,
): Promise<void> {
  try {
    await state.removeLease(id);
  } catch (error) {
    if (!(error instanceof LeaseRemovalDeferredError)) throw error;
  }
}

function validRecord(value: unknown): value is ServiceRecord {
  return (
    hasOnlyFields(value, ["version", "identity", "instance", "secret"]) &&
    value.version === 1 &&
    [value.identity, value.instance, value.secret].every(
      (v) => typeof v === "string" && SHA256_HEX.test(v),
    )
  );
}

function same(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function owned(stat: BigIntStats, directory: boolean): void {
  if (
    !(directory ? stat.isDirectory() : stat.isFile()) ||
    stat.isSymbolicLink() ||
    (!directory && stat.nlink !== 1n) ||
    (process.platform !== "win32" &&
      (stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o077n) !== 0n))
  )
    throw new ServiceUnavailableError();
}

/** Hides why, except for a change that a second read can settle. */
function unavailable(error: unknown): ServiceUnavailableError {
  return error instanceof StateFileChangedError
    ? error
    : new ServiceUnavailableError();
}

/** A small file's text, or nothing when it was removed during the read. */
async function readUnchanged(
  file: FileHandle,
  path: string,
): Promise<string | undefined> {
  const before = await file.stat({ bigint: true });
  if (before.size > 8192n) throw new ServiceUnavailableError();
  const bytes = Buffer.alloc(8193);
  const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
  const after = await file.stat({ bigint: true });
  let current: BigIntStats;
  try {
    current = await lstat(path, { bigint: true });
  } catch (error) {
    // A competing drain can remove discovery after this handle was opened.
    // Absence grants no authority; startup still requires owner.lock.
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
  if (!same(after, current)) throw new StateFileChangedError();
  if (
    bytesRead > 8192 ||
    BigInt(bytesRead) !== before.size ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  )
    throw new ServiceUnavailableError();
  return bytes.toString("utf8", 0, bytesRead);
}

/** State never contains project paths, source, jobs, diagnostics or PID authority. */
export class ServiceState {
  constructor(readonly directory: string) {
    if (!isAbsolute(directory) || directory === parse(directory).root)
      throw new ServiceUnavailableError();
  }
  private async ancestry(): Promise<void> {
    const paths: string[] = [];
    for (let path = dirname(this.directory); ; path = dirname(path)) {
      paths.push(path);
      if (path === dirname(path)) break;
    }
    for (const path of paths.reverse()) {
      const stat = await lstat(path, { bigint: true });
      if (!stat.isDirectory() || stat.isSymbolicLink())
        throw new ServiceUnavailableError();
      if (process.platform === "win32")
        (
          await import("../../../core/platform/windows/pipe.js")
        ).verifyWindowsPath(path, false);
      else if ((stat.mode & 0o022n) !== 0n && (stat.mode & 0o1000n) === 0n)
        throw new ServiceUnavailableError();
    }
  }
  private async checkDirectory(): Promise<void> {
    await this.ancestry();
    owned(await lstat(this.directory, { bigint: true }), true);
    if ((await realpath(this.directory)) !== this.directory)
      throw new ServiceUnavailableError();
    if (process.platform === "win32")
      (
        await import("../../../core/platform/windows/pipe.js")
      ).verifyWindowsPath(this.directory, true);
  }
  async prepare(): Promise<void> {
    await this.ancestry();
    if (process.platform === "win32")
      (
        await import("../../../core/platform/windows/pipe.js")
      ).createWindowsDirectory(this.directory);
    else
      await mkdir(this.directory, { mode: 0o700 }).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      });
    await this.checkDirectory();
  }
  private async checkedFile(path: string, create = false): Promise<FileHandle> {
    await this.checkDirectory();
    if (process.platform === "win32")
      (
        await import("../../../core/platform/windows/pipe.js")
      ).verifyWindowsPath(path, true);
    const file = await open(
      path,
      constants.O_NOFOLLOW |
        (create ? constants.O_CREAT | constants.O_RDWR : constants.O_RDONLY),
      0o600,
    );
    try {
      const stat = await file.stat({ bigint: true });
      if (stat.nlink === 0n) throw new StateFileChangedError();
      owned(stat, false);
      if (!same(stat, await lstat(path, { bigint: true })))
        throw new StateFileChangedError();
      await this.checkDirectory();
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  }
  /** Services start and stop at any time, so a record that changed is reread. */
  async read(): Promise<ServiceRecord | undefined> {
    for (let attempt = 1; ; attempt++)
      try {
        return await this.readOnce();
      } catch (error) {
        if (!(error instanceof StateFileChangedError) || attempt === 5)
          throw error;
      }
  }
  private async readOnce(): Promise<ServiceRecord | undefined> {
    const path = join(this.directory, "endpoint.json");
    let file: FileHandle;
    try {
      file = await this.checkedFile(path);
    } catch (error) {
      if (isFileNotFound(error)) return undefined;
      throw unavailable(error);
    }
    try {
      const json = await readUnchanged(file, path);
      if (json === undefined) return undefined;
      const value: unknown = JSON.parse(json);
      if (!validRecord(value)) throw new ServiceUnavailableError();
      return value;
    } catch (error) {
      throw unavailable(error);
    } finally {
      await file.close();
    }
  }
  async lease(id?: string, create = true): Promise<StateLease> {
    if (id !== undefined && !SHA256_HEX.test(id))
      throw new ServiceUnavailableError();
    return this.leaseFile(
      id === undefined ? "owner.lock" : `io-${id}.lock`,
      create,
    );
  }
  private async leaseFile(name: string, create: boolean): Promise<StateLease> {
    const path = join(this.directory, name);
    if (process.platform === "win32") {
      await this.checkDirectory();
      const lease = (
        await import("../../../core/platform/windows/pipe.js")
      ).openWindowsStateLease(path, create);
      return {
        acquire: lease.acquire,
        close: async () => {
          lease.close();
        },
      };
    }
    const file = await this.checkedFile(path, create);
    try {
      if ((await file.stat()).size !== 0) throw new ServiceUnavailableError();
      return await openKernelFileLease(
        file,
        () => new ServiceUnavailableError(),
      );
    } catch (error) {
      await file.close().catch(() => {});
      throw error;
    }
  }
  async lock(): Promise<(() => Promise<void>) | undefined> {
    const lease = await this.lease();
    try {
      if (lease.acquire()) return () => lease.close();
    } catch (error) {
      await lease.close();
      throw error;
    }
    await lease.close();
    return undefined;
  }
  async removeLease(id: string): Promise<void> {
    if (!SHA256_HEX.test(id)) throw new ServiceUnavailableError();
    const path = join(this.directory, `io-${id}.lock`);
    // All removers release their original I/O lease before taking this lock.
    // Serialize verification handles with deletion across processes; this
    // permanent coordination file, like owner.lock, must never be unlinked.
    const removal = await this.leaseFile("removal.lock", true);
    try {
      while (!removal.acquire())
        await new Promise((resolve) =>
          setTimeout(resolve, LIMITS.processes.pollMs),
        );
      try {
        const file = await this.checkedFile(path);
        try {
          if ((await file.stat()).size !== 0)
            throw new ServiceUnavailableError();
        } finally {
          await file.close();
        }
        try {
          await unlink(path);
        } catch (error) {
          const native = error as NodeJS.ErrnoException;
          if (
            process.platform === "win32" &&
            ["EPERM", "EACCES", "EBUSY"].includes(native.code ?? "") &&
            native.syscall === "unlink" &&
            native.path === path
          )
            throw new LeaseRemovalDeferredError();
          throw error;
        }
      } catch (error) {
        if (!isFileNotFound(error)) throw error;
      }
    } finally {
      await removal.close();
    }
  }
  async publish(value: ServiceRecord): Promise<void> {
    if (!validRecord(value)) throw new ServiceUnavailableError();
    await this.checkDirectory();
    const temporary = join(
      this.directory,
      `publish-${randomBytes(16).toString("hex")}`,
    );
    const file = await open(
      temporary,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      try {
        if (process.platform === "win32")
          (
            await import("../../../core/platform/windows/pipe.js")
          ).restrictCreatedWindowsPath(temporary);
        await file.writeFile(JSON.stringify(value));
        await file.sync();
      } finally {
        await file.close();
      }
      await this.checkDirectory();
      await rename(temporary, join(this.directory, "endpoint.json"));
    } finally {
      await unlink(temporary).catch((error) => {
        if (!isFileNotFound(error)) throw error;
      });
    }
  }
  async clear(instance: string): Promise<void> {
    if ((await this.read())?.instance === instance)
      await unlink(join(this.directory, "endpoint.json"));
  }
}
