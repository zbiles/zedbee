import { TEMPORARY_FOLDERS } from "../../../shared/temporary-folders.js";
import {
  type FileIdentity,
  fileIdentity,
  hasIdentity,
} from "../../../core/files/file-identity.js";
import { isFileNotFound } from "../../../shared/path-errors.js";
import {
  MANAGED_CONFIG_NAME,
  ManagedConfigError,
  createPrivateTemporaryDirectory,
  isUnchangedDirectory,
  validateManagedDirectory,
} from "./private-temporary-directory.js";
import { join } from "node:path";
import { lstat, open, readdir, realpath, rm } from "node:fs/promises";
import { LIMITS } from "../../../shared/settings/limits.js";
import { readBoundedBytes } from "../../../core/files/read-contained-bytes.js";

const MANAGED_ARTIFACT_NAME = /^[a-z0-9][a-z0-9._-]*$/u;

interface ManagedOutputDirectory {
  readonly path: string;
  readJson(name: string): Promise<unknown>;
  readText(name: string): Promise<string>;
  cleanup(): Promise<void>;
}

function validateArtifactName(name: string): void {
  if (
    !MANAGED_ARTIFACT_NAME.test(name) ||
    name.includes("..") ||
    name.includes("/") ||
    name.includes("\\")
  ) {
    throw new ManagedConfigError(
      "Zedbee rejected an unsafe managed artifact name.",
    );
  }
}

function validateArtifactNames(names: readonly string[]): ReadonlySet<string> {
  if (!Array.isArray(names) || names.length === 0) {
    throw new ManagedConfigError("Zedbee expected managed output artifacts.");
  }
  for (const artifact of names) validateArtifactName(artifact);
  const allowed = new Set(names);
  if (allowed.size !== names.length) {
    throw new ManagedConfigError(
      "Zedbee rejected duplicate managed artifacts.",
    );
  }
  return allowed;
}

async function readUnchangedArtifact(
  artifactPath: string,
  artifactName: string,
): Promise<string> {
  const metadata = await lstat(artifactPath, { bigint: true });
  if (
    metadata.isSymbolicLink() ||
    !metadata.isFile() ||
    metadata.size > BigInt(LIMITS.files.managedJsonBytes) ||
    (await realpath(artifactPath)) !== artifactPath
  ) {
    throw new ManagedConfigError("Zedbee rejected an unsafe managed artifact.");
  }
  const handle = await open(artifactPath, "r");
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.size > BigInt(LIMITS.files.managedJsonBytes) ||
      !hasIdentity(opened, fileIdentity(metadata))
    ) {
      throw new ManagedConfigError(
        "Zedbee rejected a managed artifact whose identity changed.",
      );
    }
    return (
      await readBoundedBytes(
        handle,
        artifactName,
        LIMITS.files.managedJsonBytes,
      )
    ).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Reads and removes only the artifacts it was told to expect. */
class PrivateOutputDirectory implements ManagedOutputDirectory {
  private cleaned = false;

  constructor(
    readonly path: string,
    private readonly identity: FileIdentity,
    private readonly allowed: ReadonlySet<string>,
  ) {}

  async readJson(artifactName: string): Promise<unknown> {
    return JSON.parse(await this.readText(artifactName)) as unknown;
  }

  async readText(artifactName: string): Promise<string> {
    validateArtifactName(artifactName);
    if (!this.allowed.has(artifactName)) {
      throw new ManagedConfigError(
        "Zedbee rejected an unexpected managed artifact.",
      );
    }
    await this.validateIdentity();
    return readUnchangedArtifact(join(this.path, artifactName), artifactName);
  }

  async cleanup(): Promise<void> {
    if (this.cleaned) return;
    try {
      await this.validateIdentity();
    } catch (error) {
      if (isFileNotFound(error)) {
        this.cleaned = true;
        return;
      }
      throw error;
    }
    await this.validateEntries();
    await rm(this.path, { recursive: true, force: false });
    this.cleaned = true;
  }

  private async validateIdentity(): Promise<void> {
    const metadata = await lstat(this.path, { bigint: true });
    if (
      !isUnchangedDirectory(metadata, this.identity) ||
      (await validateManagedDirectory(this.path)) !== this.path
    ) {
      throw new ManagedConfigError(
        "Zedbee refused a managed output directory whose identity changed.",
      );
    }
  }

  private async validateEntries(): Promise<void> {
    const entries = await readdir(this.path);
    if (entries.some((entry) => !this.allowed.has(entry))) {
      throw new ManagedConfigError(
        "Zedbee refused to clean a managed output directory with unexpected artifacts.",
      );
    }
    for (const entry of entries) {
      const metadata = await lstat(join(this.path, entry), { bigint: true });
      if (metadata.isSymbolicLink() || !metadata.isFile()) {
        throw new ManagedConfigError(
          "Zedbee refused to clean an unsafe managed artifact.",
        );
      }
    }
  }
}

export async function createManagedOutputDirectory(
  name: string,
  expectedArtifacts: readonly string[],
): Promise<ManagedOutputDirectory> {
  if (!MANAGED_CONFIG_NAME.test(name)) {
    throw new ManagedConfigError(
      "Zedbee rejected an unsafe managed output name.",
    );
  }
  const allowed = validateArtifactNames(expectedArtifacts);
  const { path, identity } = await createPrivateTemporaryDirectory(
    `${TEMPORARY_FOLDERS.duplicationOutput}${name}-`,
  );
  return new PrivateOutputDirectory(path, identity, allowed);
}
