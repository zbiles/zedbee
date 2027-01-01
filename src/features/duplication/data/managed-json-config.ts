import { TEMPORARY_FOLDERS } from "../../../shared/temporary-folders.js";
import {
  type FileIdentity,
  fileIdentity,
  hasIdentity,
} from "../../../core/files/file-identity.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import type { BigIntStats } from "node:fs";
import {
  MANAGED_CONFIG_NAME,
  ManagedConfigError,
  createPrivateTemporaryDirectory,
  isUnchangedDirectory,
  validateManagedDirectory,
} from "./private-temporary-directory.js";
import { lstat, open, readFile, readdir, rm, rmdir } from "node:fs/promises";
import { basename, join } from "node:path";

interface ManagedConfigFile {
  readonly path: string;
  cleanup(): Promise<void>;
}

function encodeConfig(value: unknown): string {
  const encoded = JSON.stringify(value, null, 2);
  if (encoded === undefined) {
    throw new ManagedConfigError(
      "Zedbee could not serialize managed JSON config.",
    );
  }
  return `${encoded}\n`;
}

/** One config file alone in a private directory, removed only while unchanged. */
class PrivateConfigFile implements ManagedConfigFile {
  readonly path: string;
  /** Unset until the file was created. */
  private fileIdentity: FileIdentity | undefined;
  private cleaned = false;

  constructor(
    private readonly directory: string,
    private readonly directoryIdentity: FileIdentity,
    name: string,
    private readonly contents: string,
  ) {
    this.path = join(directory, `${name}.json`);
  }

  async write(): Promise<void> {
    const handle = await open(this.path, "wx", 0o600);
    try {
      this.fileIdentity = fileIdentity(await handle.stat({ bigint: true }));
      await handle.writeFile(this.contents, "utf8");
    } finally {
      await handle.close();
    }
  }

  /** Bound, because callers register it as a bare cleanup callback. */
  readonly cleanup = (): Promise<void> => this.remove(true);

  /** Removes whatever a failed write left behind. */
  async discard(): Promise<void> {
    if (this.fileIdentity !== undefined) {
      await this.remove(false);
      return;
    }
    const metadata = await lstat(this.directory, { bigint: true });
    const entries = await readdir(this.directory);
    if (
      !isUnchangedDirectory(metadata, this.directoryIdentity) ||
      entries.length !== 0
    ) {
      throw new ManagedConfigError(
        "Zedbee refused to clean an incomplete managed config path whose identity changed.",
      );
    }
    await rmdir(this.directory);
  }

  private async remove(verifyContents: boolean): Promise<void> {
    if (this.cleaned || this.fileIdentity === undefined) return;
    let directoryMetadata: BigIntStats;
    try {
      directoryMetadata = await lstat(this.directory, { bigint: true });
    } catch (error) {
      if (isFileNotFound(error)) {
        this.cleaned = true;
        return;
      }
      throw error;
    }
    const size = await this.validateIdentity(
      directoryMetadata,
      this.fileIdentity,
    );
    if (
      verifyContents &&
      (size !== BigInt(Buffer.byteLength(this.contents, "utf8")) ||
        (await readFile(this.path, "utf8")) !== this.contents)
    ) {
      throw new ManagedConfigError(
        "Zedbee refused to clean a managed config whose contents changed.",
      );
    }
    await rm(this.directory, { recursive: true, force: false });
    this.cleaned = true;
  }

  /** Checks both identities and returns the file's current size. */
  private async validateIdentity(
    directoryMetadata: BigIntStats,
    expected: FileIdentity,
  ): Promise<bigint> {
    const validatedDirectory = await validateManagedDirectory(this.directory);
    const metadata = await lstat(this.path, { bigint: true });
    const entries = await readdir(this.directory);
    if (
      validatedDirectory !== this.directory ||
      !isUnchangedDirectory(directoryMetadata, this.directoryIdentity) ||
      !hasIdentity(metadata, expected) ||
      metadata.isSymbolicLink() ||
      !metadata.isFile() ||
      entries.length !== 1 ||
      entries[0] !== basename(this.path)
    ) {
      throw new ManagedConfigError(
        "Zedbee refused to clean a managed config path whose identity changed.",
      );
    }
    return metadata.size;
  }
}

export async function writeManagedJsonConfig(
  name: string,
  value: unknown,
): Promise<ManagedConfigFile> {
  if (!MANAGED_CONFIG_NAME.test(name)) {
    throw new ManagedConfigError(
      "Zedbee rejected an unsafe managed config name.",
    );
  }
  const contents = encodeConfig(value);
  const { path, identity } = await createPrivateTemporaryDirectory(
    TEMPORARY_FOLDERS.duplicationConfig,
  );
  const file = new PrivateConfigFile(path, identity, name, contents);
  try {
    await file.write();
    return file;
  } catch (error) {
    await file.discard();
    throw error;
  }
}
