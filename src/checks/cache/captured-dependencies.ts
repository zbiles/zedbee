import { LIMITS } from "../../settings/limits.js";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { compareCodeUnits } from "../../shared/compare.js";
import { isContainedPath as contained } from "../../shared/repository-path.js";
import { capturedSourceInput } from "../../project/source-capture.js";
import {
  dependencyPathParts,
  dependencyTextBytes,
  isInstalledDependencyPath,
  sanitizeDependencyInputManifest,
  type DependencyInputManifest,
  type DependencyProbe,
} from "./dependency-inputs.js";

export interface DependencyCaptureContext {
  readonly repositoryRoot: string;
  readonly snapshots?: Readonly<{ baselineDir: string; targetDir: string }>;
}
export type DependencyCaptureFailure =
  | Readonly<{
      reason: "capacity";
      resource: keyof typeof LIMITS.dependencyInputs;
      observed: number;
      limit: number;
    }>
  | Readonly<{
      reason: "unsupported-scope" | "unreadable-input" | "inputs-changed";
    }>
  | Readonly<{ reason: "invalid-manifest"; lookup?: string }>;
type Entry = {
  readonly probe: Exclude<DependencyProbe, { kind: "directory" }>;
  readonly text?: string;
  readonly bytes?: Buffer;
  readonly passthrough?: string;
  readonly unavailable?: boolean;
};
const digest = (value: string | Buffer): string =>
  createHash("sha256").update(value).digest("hex");
function hasDependencyEntry(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    // lstat still throws ENOTDIR when an earlier path component is a file.
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}
function canonical(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}
function decode(buffer: Buffer): string {
  if (buffer[0] === 254 && buffer[1] === 255) {
    const even = buffer.subarray(0, buffer.length & ~1);
    even.swap16();
    return buffer.toString("utf16le", 2);
  }
  if (buffer[0] === 255 && buffer[1] === 254)
    return buffer.toString("utf16le", 2);
  return buffer.toString(
    "utf8",
    buffer[0] === 239 && buffer[1] === 187 && buffer[2] === 191 ? 3 : 0,
  );
}
function isMissingPathError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}
/** True only when lstat itself reports the path as missing. */
function isLstatMissing(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return isMissingPathError(error);
  }
}

/** One collect owns this view; callers may share it across sides and programs. */
export class CapturedDependencies {
  private readonly roots: Readonly<Record<string, string>>;
  private readonly aliases: Readonly<Record<string, string>>;
  /** Alias entries sorted for `identify()`: longest root first, then by
   * specificity. `aliases` never changes after construction, so the order
   * is computed once instead of per `identify()` call. */
  private readonly aliasesByLength: readonly (readonly [string, string])[];
  /** Aliases then canonical roots, longest path first, for `supportedAbsence`. */
  private readonly mappingsByLength: readonly (readonly [string, string])[];
  private readonly allowed: Readonly<Record<string, string | undefined>>;
  private readonly rootsIdentity: string;
  private readonly entries = new Map<string, Entry>();
  private readonly listings = new Map<
    string,
    Extract<DependencyProbe, { kind: "directory" }>
  >();
  private bytes = 0;
  private names = 0;
  private metadataBytes = 128;
  /** Optional acceleration consumes spare metadata capacity, never probe budget. */
  private readonly lexicalLookups = new Map<string, Entry>();
  private lookupBytes = 0;
  private supported = true;
  private captureFailure: DependencyCaptureFailure | undefined;

  /** Source-free, bounded first cause; never include paths or input contents. */
  failure(): DependencyCaptureFailure | undefined {
    return this.captureFailure;
  }

  private fail(failure: DependencyCaptureFailure): void {
    this.supported = false;
    this.captureFailure ??= Object.freeze(failure);
  }

  private capacity(
    resource: keyof typeof LIMITS.dependencyInputs,
    observed: number,
  ): void {
    this.fail({
      reason: "capacity",
      resource,
      observed: Math.min(observed, Number.MAX_SAFE_INTEGER),
      limit: LIMITS.dependencyInputs[resource],
    });
  }

  constructor(
    readonly context: DependencyCaptureContext,
    readonly snapshotOnly: boolean | "knip" = false,
    private readonly useCapturedSources = true,
  ) {
    this.aliases = {
      packages: resolve(context.repositoryRoot, "node_modules"),
      typescript: dirname(fileURLToPath(import.meta.resolve("typescript"))),
      repository: resolve(context.repositoryRoot),
      ...(context.snapshots === undefined
        ? {}
        : {
            baseline: resolve(context.snapshots.baselineDir),
            target: resolve(context.snapshots.targetDir),
          }),
    };
    const priority = (name: string) =>
      snapshotOnly ? (name === "baseline" ? 2 : name === "target" ? 1 : 0) : 0;
    this.aliasesByLength = Object.freeze(
      Object.entries(this.aliases)
        .sort(
          (a, b) =>
            b[1].length - a[1].length || priority(b[0]) - priority(a[0]),
        )
        .map(([name, path]) => Object.freeze([name, path] as const)),
    );
    this.roots = Object.fromEntries(
      Object.entries(this.aliases).map(([name, path]) => [
        name,
        canonical(path) ?? path,
      ]),
    );
    this.mappingsByLength = Object.freeze(
      [...Object.entries(this.aliases), ...Object.entries(this.roots)].sort(
        (a, b) => b[1].length - a[1].length,
      ),
    );
    this.allowed = snapshotOnly
      ? {
          baseline:
            context.snapshots === undefined
              ? undefined
              : canonical(this.roots.baseline!),
          target:
            context.snapshots === undefined
              ? undefined
              : canonical(this.roots.target!),
        }
      : {
          packages: canonical(this.roots.packages!),
          typescript: canonical(this.roots.typescript!),
        };
    this.rootsIdentity = digest(
      JSON.stringify(
        snapshotOnly
          ? {
              policy:
                snapshotOnly === "knip"
                  ? "knip-snapshot-manifests-v2"
                  : "knip-snapshot-v1",
              repository: this.roots.repository,
            }
          : {
              policy: "installed-packages-v2",
              repository: this.roots.repository,
              allowed: this.allowed,
            },
      ),
    );
  }

  private allowedRoot(real: string): readonly [string, string] | undefined {
    const root = Object.entries(this.allowed).find(
      (entry): entry is [string, string] =>
        entry[1] !== undefined && contained(entry[1], real),
    );
    if (root !== undefined) return root;
    const repository = this.roots.repository!;
    // Knip may read installed command metadata, never installed source code.
    // Canonical containment also rejects package links into live source/outside.
    const installedRead = this.snapshotOnly
      ? this.snapshotOnly === "knip" && basename(real) === "package.json"
      : true;
    if (
      installedRead &&
      contained(repository, real) &&
      isInstalledDependencyPath(relative(repository, real).split(sep).join("/"))
    )
      return ["repository", repository];
    return undefined;
  }

  /** Missing leaves are trustworthy only after checking their nearest existing
   * ancestor. A package link into live source, outside, or nowhere is denied. */
  private supportedAbsence(absolute: string): boolean {
    let parent = dirname(absolute);
    for (let depth = 0; depth < 128; depth++) {
      const verdict = this.existingAncestorVerdict(parent);
      if (verdict !== undefined) return verdict;
      const next = dirname(parent);
      if (next === parent) return false;
      parent = next;
    }
    return false;
  }

  /** Decides from `parent` when it exists; undefined means try its parent. */
  private existingAncestorVerdict(parent: string): boolean | undefined {
    try {
      if (!hasDependencyEntry(parent)) return undefined;
      const real = realpathSync(parent);
      const metadata = statSync(real);
      if (!metadata.isDirectory() && !metadata.isFile()) return false;
      return this.isTrustedAncestor(parent, real);
    } catch (error) {
      if (!isMissingPathError(error)) return false;
      return isLstatMissing(parent) ? undefined : false;
    }
  }

  private isTrustedAncestor(parent: string, real: string): boolean {
    const mapping = this.mappingsByLength.find(([, alias]) =>
      contained(alias, parent),
    );
    if (
      mapping !== undefined &&
      real === resolve(this.roots[mapping[0]]!, relative(mapping[1], parent))
    )
      return true;
    if (
      this.mappingsByLength.some(
        ([name, alias]) =>
          contained(parent, alias) &&
          resolve(real, relative(parent, alias)) === this.roots[name],
      )
    )
      return true;
    return this.allowedRoot(real) !== undefined;
  }

  private identify(path: string): string {
    const absolute = resolve(path);
    for (const [name, root] of this.aliasesByLength) {
      if (contained(root, absolute))
        return `${name}:${relative(root, absolute).split(sep).join("/") || "."}`;
    }
    for (const [name, root] of Object.entries(this.roots)) {
      if (contained(root, absolute))
        return `${name}:${relative(root, absolute).split(sep).join("/") || "."}`;
    }
    for (const [name, root] of Object.entries(this.roots)) {
      // Normalize only ancestry shared with the trusted root. Resolving the
      // candidate's parent here would erase a dependency-directory symlink.
      let shared = this.aliases[name]!;
      while (!contained(shared, absolute) && dirname(shared) !== shared)
        shared = dirname(shared);
      const canonicalAbsolute = resolve(
        canonical(shared) ?? shared,
        relative(shared, absolute),
      );
      const candidate = `${name}:${relative(root, canonicalAbsolute).split(sep).join("/")}`;
      try {
        dependencyPathParts(candidate);
        return candidate;
      } catch {
        /* try another semantic ancestor */
      }
    }
    throw new TypeError("Unsupported dependency scope");
  }

  private path(identifier: string): string {
    const [name, path] = dependencyPathParts(identifier);
    const root = this.roots[name];
    if (root === undefined) throw new TypeError("Unavailable dependency root");
    return resolve(root, ...path.split("/"));
  }

  private retain(bytes: number): boolean {
    if (!this.supported) return false;
    this.metadataBytes += bytes;
    if (
      this.metadataBytes + this.lookupBytes >
      LIMITS.dependencyInputs.metadataBytes
    ) {
      this.lexicalLookups.clear();
      this.lookupBytes = 0;
    }
    if (this.metadataBytes > LIMITS.dependencyInputs.metadataBytes) {
      this.capacity("metadataBytes", this.metadataBytes);
      return false;
    }
    if (
      this.entries.size + this.listings.size >=
      LIMITS.dependencyInputs.probes
    ) {
      this.capacity("probes", this.entries.size + this.listings.size + 1);
      return false;
    }
    return true;
  }

  private capture(path: string): Entry {
    const absolute = resolve(path);
    const previous = this.lexicalLookups.get(absolute);
    if (previous !== undefined) return previous;
    const entry = this.captureUncached(absolute);
    const bytes = dependencyTextBytes(absolute) + 128;
    if (
      this.supported &&
      this.entries.get(entry.probe.path) === entry &&
      this.lookupBytes + bytes <= LIMITS.observationCache.lookupBytes &&
      this.metadataBytes + this.lookupBytes + bytes <=
        LIMITS.dependencyInputs.metadataBytes
    ) {
      this.lexicalLookups.set(absolute, entry);
      this.lookupBytes += bytes;
    }
    return entry;
  }

  private captureUncached(absolute: string): Entry {
    const identifier = this.checkedIdentifier(absolute);
    if (typeof identifier !== "string") return identifier;
    const previous = this.entries.get(identifier);
    if (previous !== undefined) return previous;
    const captured = this.captureSnapshotSource(absolute, identifier);
    if (captured !== undefined) return captured;
    const entry = this.captureLive(absolute, identifier);
    // Passthrough entries are never retained.
    if (entry.passthrough !== undefined) return entry;
    if (
      this.retain(
        dependencyTextBytes(identifier) +
          512 +
          (entry.probe.kind === "file"
            ? dependencyTextBytes(entry.probe.realPath)
            : 0),
      )
    )
      this.entries.set(identifier, entry);
    return entry;
  }

  /** The probe identifier, or the denied entry for an invalid one. */
  private checkedIdentifier(absolute: string): string | Entry {
    let identifier: string;
    try {
      identifier = this.identify(absolute);
    } catch {
      this.fail({ reason: "unsupported-scope" });
      identifier = `unsupported:${absolute}`;
    }
    if (!this.supported) return identifier;
    try {
      dependencyPathParts(identifier);
      return identifier;
    } catch {
      this.fail({ reason: "invalid-manifest", lookup: identifier });
      return {
        probe: {
          kind: "entry",
          path: identifier,
          entryType: "denied",
          identity: digest("unsupported"),
        },
      };
    }
  }

  /** Records a capacity failure when one more file of `size` bytes does not fit. */
  private exceedsByteBudget(size: number): boolean {
    if (size > LIMITS.dependencyInputs.fileBytes) {
      this.capacity("fileBytes", size);
      return true;
    }
    if (this.bytes + size > LIMITS.dependencyInputs.bytes) {
      this.capacity("bytes", this.bytes + size);
      return true;
    }
    return false;
  }

  private captureSnapshotSource(
    absolute: string,
    identifier: string,
  ): Entry | undefined {
    if (!this.snapshotOnly || !this.useCapturedSources) return undefined;
    for (const name of ["baseline", "target"] as const) {
      const root = this.roots[name];
      if (root === undefined || !contained(root, absolute)) continue;
      const input = capturedSourceInput(
        root,
        relative(root, absolute).split(sep).join("/"),
      );
      if (
        input?.entry?.targetKind !== "file" ||
        input.text === undefined ||
        input.digest === undefined
      )
        continue;
      return this.retainSnapshotSource(
        name,
        root,
        identifier,
        input.text,
        input.digest,
        input.entry.canonicalPath,
      );
    }
    return undefined;
  }

  private retainSnapshotSource(
    name: "baseline" | "target",
    root: string,
    identifier: string,
    text: string,
    textDigest: string,
    real: string,
  ): Entry {
    const bytes = Buffer.from(text, "utf8");
    if (digest(bytes) !== textDigest) {
      this.fail({ reason: "inputs-changed" });
      throw new RangeError("Unsupported captured snapshot bytes");
    }
    if (this.exceedsByteBudget(bytes.length))
      throw new RangeError("Unsupported captured snapshot bytes");
    if (!contained(root, real))
      throw new TypeError("Invalid captured snapshot path");
    const realPath = `${name}:${relative(root, real).split(sep).join("/")}`;
    const entry: Entry = {
      probe: { kind: "file", path: identifier, digest: textDigest, realPath },
      text,
      bytes,
    };
    this.bytes += bytes.length;
    if (
      !this.retain(
        dependencyTextBytes(identifier) + 512 + dependencyTextBytes(realPath),
      )
    )
      throw new RangeError("Snapshot capture capacity");
    this.entries.set(identifier, entry);
    return entry;
  }

  private captureLive(absolute: string, identifier: string): Entry {
    let fallback: Entry | undefined;
    try {
      const link = lstatSync(absolute);
      const real = realpathSync(absolute);
      const metadata = statSync(real);
      const allowed = this.allowedRoot(real);
      if (!metadata.isFile() || allowed === undefined)
        return this.directoryOrDeniedEntry(
          identifier,
          real,
          link.isSymbolicLink(),
          metadata.isDirectory(),
        );
      const realPath = relative(allowed[1], real).split(sep).join("/");
      fallback = {
        probe: {
          kind: "file",
          path: identifier,
          digest: digest("uncached"),
          realPath: `${allowed[0]}:${realPath}`,
        },
        passthrough: real,
      };
      if (this.exceedsByteBudget(metadata.size)) {
        if (this.snapshotOnly)
          throw new RangeError("Snapshot capture capacity");
        // Leave exceptional large reads to the analyzer, without retaining them.
        return fallback;
      }
      const buffer = this.readLiveFile(absolute, real, metadata);
      this.bytes += buffer.length;
      return {
        probe: {
          kind: "file",
          path: identifier,
          digest: digest(buffer),
          realPath: `${allowed[0]}:${realPath || "."}`,
        },
        text: decode(this.snapshotOnly ? Buffer.from(buffer) : buffer),
        ...(this.snapshotOnly ? { bytes: buffer } : {}),
      };
    } catch (error) {
      if (fallback === undefined)
        return this.unreadableEntry(absolute, identifier, error);
      this.recordPassthroughFailure(absolute, fallback);
      if (this.snapshotOnly) throw error;
      return fallback;
    }
  }

  /** Reads `real` through a no-follow descriptor that must still be `metadata`. */
  private readLiveFile(
    absolute: string,
    real: string,
    metadata: Stats,
  ): Buffer {
    const fd = openSync(
      real,
      constants.O_RDONLY |
        (constants.O_NONBLOCK ?? 0) |
        (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const before = fstatSync(fd);
      if (
        before.dev !== metadata.dev ||
        before.ino !== metadata.ino ||
        canonical(absolute) !== real
      ) {
        this.fail({ reason: "inputs-changed" });
        throw new Error("Changed dependency path");
      }
      if (
        !before.isFile() ||
        before.size > LIMITS.dependencyInputs.fileBytes ||
        this.bytes + before.size > LIMITS.dependencyInputs.bytes
      )
        throw new RangeError("Dependency capture bound");
      const buffer = this.readExactly(fd, before.size);
      const after = fstatSync(fd);
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs ||
        canonical(absolute) !== real
      )
        this.fail({ reason: "inputs-changed" });
      return buffer;
    } finally {
      closeSync(fd);
    }
  }

  private readExactly(fd: number, size: number): Buffer {
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < buffer.length) {
      const count = readSync(
        fd,
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (count === 0) {
        this.fail({ reason: "inputs-changed" });
        throw new Error("Changed dependency input");
      }
      offset += count;
    }
    return buffer;
  }

  private directoryOrDeniedEntry(
    identifier: string,
    real: string,
    isLink: boolean,
    isDirectory: boolean,
  ): Entry {
    const scopeRoot = this.roots[identifier.split(":")[0]!] ?? "";
    const observed =
      this.snapshotOnly && contained(scopeRoot, real)
        ? this.identify(real)
        : real;
    return {
      probe: {
        kind: "entry",
        path: identifier,
        entryType: isDirectory ? "directory" : "denied",
        identity: digest(
          `${observed}:${String(isLink)}:${String(isDirectory)}`,
        ),
      },
    };
  }

  private recordPassthroughFailure(absolute: string, fallback: Entry): void {
    if (canonical(absolute) !== fallback.passthrough)
      this.fail({ reason: "inputs-changed" });
    this.fail({ reason: "unreadable-input" });
  }

  /** A dangling symlink is present, and cannot be serialized as absence. */
  private unreadableEntry(
    absolute: string,
    identifier: string,
    error: unknown,
  ): Entry {
    if (
      isMissingPathError(error) &&
      isLstatMissing(absolute) &&
      this.supportedAbsence(absolute)
    )
      return { probe: { kind: "missing", path: identifier } };
    this.fail({ reason: "unreadable-input" });
    return {
      probe: {
        kind: "entry",
        path: identifier,
        entryType: "denied",
        identity: digest("unsupported"),
      },
      unavailable: !existsSync(absolute),
    };
  }

  fileExists(path: string): boolean {
    return this.capture(path).probe.kind === "file";
  }
  /** Used by the snapshot-only Knip guard; links and denied entries are present. */
  assertMissing(path: string): void {
    if (this.capture(path).probe.kind !== "missing")
      throw new TypeError(
        "Dead-code dependency resolution escaped the snapshot",
      );
  }
  /** Exact captured bytes for the controlled Knip filesystem. Never passthrough. */
  readBytes(path: string, expectedCanonicalPath?: string): Buffer {
    if (!this.snapshotOnly) throw new TypeError("Snapshot capture required");
    const entry = this.capture(path);
    if (entry.bytes === undefined)
      throw new TypeError("Unavailable snapshot bytes");
    if (
      expectedCanonicalPath !== undefined &&
      (entry.probe.kind !== "file" ||
        entry.probe.realPath !== this.identify(expectedCanonicalPath))
    )
      throw new TypeError("Snapshot link changed during capture");
    return entry.bytes;
  }
  packageFileExists(path: string): boolean {
    const probe = this.capture(path).probe;
    return (
      probe.kind === "file" &&
      (probe.realPath.startsWith("packages:") ||
        (!this.snapshotOnly &&
          probe.realPath.startsWith("repository:") &&
          isInstalledDependencyPath(
            probe.realPath.slice("repository:".length),
          )))
    );
  }
  /** Optional proofs may only consume bounded captured bytes, never analyzer
   * passthrough data after a capacity or trust-boundary failure. */
  readCapturedFile(path: string): string | undefined {
    if (this.failure() !== undefined) return undefined;
    const entry = this.capture(path);
    return this.failure() === undefined && entry.passthrough === undefined
      ? entry.text
      : undefined;
  }
  readFile(path: string): string | undefined {
    const entry = this.capture(path);
    if (entry.passthrough === undefined) return entry.text;
    let fd: number | undefined;
    try {
      const real = canonical(path);
      if (real === undefined || this.allowedRoot(real) === undefined)
        return undefined;
      const metadata = statSync(real);
      fd = openSync(
        real,
        constants.O_RDONLY |
          (constants.O_NONBLOCK ?? 0) |
          (constants.O_NOFOLLOW ?? 0),
      );
      const opened = fstatSync(fd);
      if (
        !opened.isFile() ||
        opened.dev !== metadata.dev ||
        opened.ino !== metadata.ino ||
        canonical(path) !== real
      )
        return undefined;
      const bytes = readFileSync(fd);
      if (canonical(path) !== real) return undefined;
      return decode(bytes);
    } catch {
      return undefined;
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  directoryExists(path: string): boolean {
    const probe = this.capture(path).probe;
    return probe.kind === "entry" && probe.entryType === "directory";
  }
  /** Preserve the compiler's logical realpath behavior while observing link identity. */
  realpath(path: string): string {
    this.capture(path);
    return resolve(path);
  }
  directoryEntries(
    path: string,
  ): Extract<DependencyProbe, { kind: "directory" }>["names"] {
    const absolute = resolve(path);
    const captured = this.capture(absolute);
    const identifier = captured.probe.path;
    const previous = this.listings.get(identifier);
    if (previous !== undefined) return previous.names;
    const entry = captured.probe;
    if (entry.kind === "missing" || captured.unavailable === true) return [];
    if (entry.kind !== "entry" || entry.entryType !== "directory")
      throw new TypeError("Expected dependency directory");
    try {
      const names = readdirSync(absolute, { withFileTypes: true })
        .map((item) => ({
          name: item.name,
          type: item.isDirectory()
            ? ("directory" as const)
            : item.isFile()
              ? ("file" as const)
              : item.isSymbolicLink()
                ? ("symlink" as const)
                : ("other" as const),
        }))
        .sort((a, b) => compareCodeUnits(a.name, b.name));
      this.names += names.length;
      if (this.names > LIMITS.dependencyInputs.names) {
        this.capacity("names", this.names);
        return names;
      }
      if (
        !this.retain(
          dependencyTextBytes(identifier) +
            256 +
            names.reduce(
              (bytes, item) => bytes + dependencyTextBytes(item.name) + 256,
              0,
            ),
        )
      ) {
        return names;
      }
      const probe = {
        kind: "directory" as const,
        path: entry.path,
        identity: entry.identity,
        names: Object.freeze(names.map((name) => Object.freeze(name))),
      };
      this.listings.set(identifier, probe);
      return probe.names;
    } catch (error) {
      this.fail({ reason: "unreadable-input" });
      throw error;
    }
  }
  getDirectories(path: string): string[] {
    try {
      return this.directoryEntries(path)
        .filter(
          (item) =>
            item.type === "directory" ||
            (item.type === "symlink" &&
              this.directoryExists(resolve(path, item.name))),
        )
        .map((item) => item.name);
    } catch {
      return [];
    }
  }
  manifest(): DependencyInputManifest | undefined {
    if (!this.supported) return undefined;
    try {
      return sanitizeDependencyInputManifest({
        version: 1,
        roots: this.rootsIdentity,
        probes: [
          ...[...this.entries.values()].map((entry) => entry.probe),
          ...this.listings.values(),
        ].sort((a, b) =>
          `${a.path}:${a.kind}` < `${b.path}:${b.kind}` ? -1 : 1,
        ),
      });
    } catch {
      this.fail({ reason: "invalid-manifest" });
      return undefined;
    }
  }
  private matches(manifest: DependencyInputManifest): boolean {
    try {
      const safe = sanitizeDependencyInputManifest(manifest);
      if (safe.roots !== this.rootsIdentity) return false;
      for (const probe of safe.probes) {
        const path = this.path(probe.path);
        if (probe.kind === "directory") this.directoryEntries(path);
        else this.capture(path);
      }
      return JSON.stringify(this.manifest()) === JSON.stringify(safe);
    } catch {
      return false;
    }
  }
  /** Always observe live inputs afresh, including when this view has been used. */
  validate(manifest: DependencyInputManifest): boolean {
    return CapturedDependencies.validate(
      manifest,
      this.context,
      this.snapshotOnly,
    );
  }
  static validate(
    manifest: DependencyInputManifest,
    context: DependencyCaptureContext,
    snapshotOnly: boolean | "knip" = false,
  ): boolean {
    return new CapturedDependencies(context, snapshotOnly, false).matches(
      manifest,
    );
  }
}

export function validateDependencyInputs(
  manifest: DependencyInputManifest | undefined,
  context: DependencyCaptureContext,
  snapshotOnly: boolean | "knip" = false,
): boolean {
  return (
    manifest !== undefined &&
    CapturedDependencies.validate(manifest, context, snapshotOnly)
  );
}
