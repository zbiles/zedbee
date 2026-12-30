import { sha256Hex } from "../../../shared/sha256.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  opendir,
  readlink,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { compareCodeUnits } from "../../../shared/compare.js";
import { isContainedPath } from "../../../shared/repository-path.js";

export interface ImportCaptureProvenance {
  readonly version: 1;
  readonly sha256: string;
  readonly configPaths: readonly string[];
}

const OMITTED = new Set([
  ".git",
  "node_modules",
  ".cache",
  ".next",
  ".turbo",
  "coverage",
]);

export class ImportCaptureError extends Error {
  constructor() {
    super(
      "The project configuration inputs cannot be captured within the supported bounded layout; one-time import is unavailable.",
    );
    this.name = "ImportCaptureError";
  }
}

/** Refuse symlink substitutions and growth without ever reading beyond the cap. */
export async function readBoundedImportFile(
  source: string,
  root: string,
): Promise<Buffer> {
  const parent = await realpath(dirname(source));
  if (!isContainedPath(root, parent)) throw new ImportCaptureError();
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > LIMITS.mirror.fileBytes)
      throw new ImportCaptureError();
    const buffer = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    const named = await lstat(source);
    if (
      offset !== before.size ||
      after.size !== before.size ||
      after.mtimeMs !== before.mtimeMs ||
      named.isSymbolicLink() ||
      named.dev !== before.dev ||
      named.ino !== before.ino ||
      (await realpath(dirname(source))) !== parent
    )
      throw new ImportCaptureError();
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function directoryNames(source: string): Promise<string[]> {
  const names: string[] = [];
  const directory = await opendir(source);
  let seen = 0;
  for await (const entry of directory) {
    if (++seen > LIMITS.projectPrettier.importEntries)
      throw new ImportCaptureError();
    if (!OMITTED.has(entry.name)) names.push(entry.name);
  }
  return names.sort();
}

interface CapturedSource {
  readonly source: string;
  readonly sha256: string;
  readonly root: string;
  readonly real: string;
}

interface CopiedTree {
  readonly sourceRoot: string;
  readonly canonicalRoot: string;
  readonly destinationRoot: string;
  readonly keyRoot: string;
}

function digest(data: Buffer | string): string {
  return sha256Hex(data);
}

function entryKey({ keyRoot, sourceRoot }: CopiedTree, source: string): string {
  return `${keyRoot}/${relative(sourceRoot, source)}`;
}

/** Reads a recorded input again, in the form its key says was hashed. */
async function readAgain(
  key: string,
  { source, root }: CapturedSource,
): Promise<Buffer | string> {
  if (key.endsWith("#target")) return realpath(source);
  if (key.endsWith("#link")) return readlink(source);
  if (key.endsWith("#directory")) {
    if (!(await lstat(source)).isDirectory()) throw new ImportCaptureError();
    return (await directoryNames(source)).join("\0");
  }
  return readBoundedImportFile(source, root);
}

/** One accumulator is shared by repository files and every declared package. */
export class ImportSourceCapture {
  private readonly sources = new Map<string, CapturedSource>();
  private bytes = 0;
  private entries = 0;

  constructor(
    private readonly signal: AbortSignal,
    private readonly configPaths: readonly string[] = [],
  ) {}

  async copy(
    sourceRoot: string,
    destinationRoot: string,
    keyRoot: string,
  ): Promise<void> {
    const canonicalRoot = await realpath(sourceRoot);
    await this.copyEntry(
      { sourceRoot, canonicalRoot, destinationRoot, keyRoot },
      sourceRoot,
      destinationRoot,
    );
  }

  async recordLink(key: string, source: string, target: string): Promise<void> {
    await this.record(`${key}#target`, source, target, target);
  }

  provenance(): ImportCaptureProvenance {
    const hash = createHash("sha256");
    for (const [key, value] of [...this.sources].sort(([a], [b]) =>
      compareCodeUnits(a, b),
    ))
      hash.update(key).update("\0").update(value.sha256).update("\0");
    return Object.freeze({
      version: 1,
      sha256: hash.digest("hex"),
      configPaths: Object.freeze([...this.configPaths].sort()),
    });
  }

  /** Recheck the actual captured inputs, including directory membership. */
  async verify(): Promise<void> {
    for (const [key, value] of this.sources) {
      this.signal.throwIfAborted();
      if ((await realpath(value.source)) !== value.real)
        throw new ImportCaptureError();
      if (digest(await readAgain(key, value)) !== value.sha256)
        throw new ImportCaptureError();
    }
  }

  private async record(
    key: string,
    source: string,
    data: Buffer | string,
    root: string,
  ): Promise<void> {
    if (++this.entries > LIMITS.projectPrettier.importEntries)
      throw new ImportCaptureError();
    this.sources.set(key, {
      source,
      root,
      real: await realpath(source),
      sha256: digest(data),
    });
  }

  private async copyEntry(
    tree: CopiedTree,
    source: string,
    destination: string,
  ): Promise<void> {
    this.signal.throwIfAborted();
    const metadata = await lstat(source);
    if (metadata.isSymbolicLink())
      await this.copyLink(tree, source, destination);
    else if (metadata.isDirectory())
      await this.copyDirectory(tree, source, destination, metadata);
    else if (metadata.isFile()) await this.copyFile(tree, source, destination);
    else throw new ImportCaptureError();
  }

  /** Never introduce a live link or traverse outside the approved root. */
  private async copyLink(
    tree: CopiedTree,
    source: string,
    destination: string,
  ): Promise<void> {
    const target = await realpath(source);
    if (!isContainedPath(tree.canonicalRoot, target))
      throw new ImportCaptureError();
    if (!(await lstat(target)).isFile()) throw new ImportCaptureError();
    await this.record(
      `${entryKey(tree, source)}#link`,
      source,
      await readlink(source),
      tree.canonicalRoot,
    );
    await mkdir(dirname(destination), { recursive: true });
    const mirroredTarget = join(
      tree.destinationRoot,
      relative(tree.canonicalRoot, target),
    );
    await symlink(
      relative(dirname(destination), mirroredTarget),
      destination,
      "file",
    );
  }

  private async copyDirectory(
    tree: CopiedTree,
    source: string,
    destination: string,
    before: Stats,
  ): Promise<void> {
    if (!isContainedPath(tree.canonicalRoot, await realpath(source)))
      throw new ImportCaptureError();
    const children = await directoryNames(source);
    const after = await lstat(source);
    if (
      after.isSymbolicLink() ||
      before.dev !== after.dev ||
      before.ino !== after.ino
    )
      throw new ImportCaptureError();
    await this.record(
      `${entryKey(tree, source)}#directory`,
      source,
      children.join("\0"),
      tree.canonicalRoot,
    );
    for (const child of children)
      await this.copyEntry(tree, join(source, child), join(destination, child));
  }

  private async copyFile(
    tree: CopiedTree,
    source: string,
    destination: string,
  ): Promise<void> {
    const size = (await lstat(source)).size;
    if (
      size > LIMITS.mirror.fileBytes ||
      (this.bytes += size) > LIMITS.projectPrettier.importBytes
    )
      throw new ImportCaptureError();
    const data = await readBoundedImportFile(source, tree.canonicalRoot);
    if (data.length !== size) throw new ImportCaptureError();
    await this.record(entryKey(tree, source), source, data, tree.canonicalRoot);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, data, { mode: 0o600 });
  }
}
