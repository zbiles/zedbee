import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { isMissingPathError } from "../../../shared/path-errors.js";
import {
  existsSync,
  lstatSync,
  realpathSync,
  statSync,
  type Stats,
} from "node:fs";
import { resolve } from "node:path";
import { capturedSourceInput } from "../../files/source-capture.js";
import { isContainedPath as contained } from "../../../shared/repository-path.js";
import type { CaptureFailures } from "./capture-failure.js";
import { BoundedFileReader, decodeSource } from "./dependency-files.js";
import { dependencyPathParts } from "./dependency-inputs.js";
import type { DependencyRoots, SnapshotOnly } from "./dependency-roots.js";
import { canonical } from "./path-presence.js";
import type { CapturedEntry, ProbeStore } from "./probe-store.js";
import { sha256Hex } from "../../../shared/sha256.js";

/** State one capture's readers all share. */
interface CaptureParts {
  readonly roots: DependencyRoots;
  readonly failures: CaptureFailures;
  readonly store: ProbeStore;
}

/** Observes single paths: what each one is and, for a file, its contents. */
export class EntryCapture {
  private readonly reader: BoundedFileReader;

  private readonly roots: DependencyRoots;
  private readonly failures: CaptureFailures;
  private readonly store: ProbeStore;

  constructor(
    shared: CaptureParts,
    private readonly snapshotOnly: SnapshotOnly,
    private readonly useCapturedSources: boolean,
  ) {
    this.roots = shared.roots;
    this.failures = shared.failures;
    this.store = shared.store;
    this.reader = new BoundedFileReader(shared.failures);
  }

  /** Observes a path once; later calls return the same entry. */
  capture(path: string): CapturedEntry {
    const absolute = resolve(path);
    const previous = this.store.lookup(absolute);
    if (previous !== undefined) return previous;
    const entry = this.captureUncached(absolute);
    this.store.rememberLookup(absolute, entry);
    return entry;
  }

  private captureUncached(absolute: string): CapturedEntry {
    const identifier = this.checkedIdentifier(absolute);
    if (typeof identifier !== "string") return identifier;
    const previous = this.store.entry(identifier);
    if (previous !== undefined) return previous;
    const captured = this.captureSnapshotSource(absolute, identifier);
    if (captured !== undefined) return captured;
    const entry = this.captureLive(absolute, identifier);
    // Passthrough entries are never retained.
    if (entry.passthrough === undefined) this.store.addEntry(identifier, entry);
    return entry;
  }

  /** The probe identifier, or the denied entry for an invalid one. */
  private checkedIdentifier(absolute: string): string | CapturedEntry {
    let identifier: string;
    try {
      identifier = this.roots.identify(absolute);
    } catch {
      this.failures.fail({ reason: "unsupported-scope" });
      identifier = `unsupported:${absolute}`;
    }
    if (this.failures.first !== undefined) return identifier;
    try {
      dependencyPathParts(identifier);
      return identifier;
    } catch {
      this.failures.fail({ reason: "invalid-manifest", lookup: identifier });
      return {
        probe: {
          kind: "entry",
          path: identifier,
          entryType: "denied",
          identity: sha256Hex("unsupported"),
        },
      };
    }
  }

  private captureSnapshotSource(
    absolute: string,
    identifier: string,
  ): CapturedEntry | undefined {
    if (!this.snapshotOnly || !this.useCapturedSources) return undefined;
    for (const name of ["baseline", "target"] as const) {
      const root = this.roots.directory(name);
      if (root === undefined || !contained(root, absolute)) continue;
      const input = capturedSourceInput(
        root,
        relativeRepositoryPath(root, absolute),
      );
      if (
        input?.entry?.targetKind !== "file" ||
        input.text === undefined ||
        input.digest === undefined
      )
        continue;
      return this.retainSnapshotSource({
        name,
        root,
        identifier,
        text: input.text,
        textDigest: input.digest,
        real: input.entry.canonicalPath,
      });
    }
    return undefined;
  }

  private retainSnapshotSource({
    name,
    root,
    identifier,
    text,
    textDigest,
    real,
  }: {
    readonly name: "baseline" | "target";
    readonly root: string;
    readonly identifier: string;
    readonly text: string;
    readonly textDigest: string;
    readonly real: string;
  }): CapturedEntry {
    const bytes = Buffer.from(text, "utf8");
    if (sha256Hex(bytes) !== textDigest) {
      this.failures.fail({ reason: "inputs-changed" });
      throw new RangeError("Unsupported captured snapshot bytes");
    }
    if (this.reader.exceedsByteBudget(bytes.length))
      throw new RangeError("Unsupported captured snapshot bytes");
    if (!contained(root, real))
      throw new TypeError("Invalid captured snapshot path");
    const realPath = `${name}:${relativeRepositoryPath(root, real)}`;
    const entry: CapturedEntry = {
      probe: { kind: "file", path: identifier, digest: textDigest, realPath },
      text,
      bytes,
    };
    this.reader.count(bytes.length);
    if (!this.store.addEntry(identifier, entry))
      throw new RangeError("Snapshot capture capacity");
    return entry;
  }

  private captureLive(absolute: string, identifier: string): CapturedEntry {
    let fallback: CapturedEntry | undefined;
    let link: Stats | undefined;
    try {
      link = lstatSync(absolute);
      const real = realpathSync(absolute);
      const metadata = statSync(real);
      const allowed = this.roots.allowedRoot(real);
      if (!metadata.isFile() || allowed === undefined)
        return this.directoryOrDeniedEntry(
          identifier,
          real,
          link.isSymbolicLink(),
          metadata.isDirectory(),
        );
      const realPath = relativeRepositoryPath(allowed[1], real);
      fallback = {
        probe: {
          kind: "file",
          path: identifier,
          digest: sha256Hex("uncached"),
          realPath: `${allowed[0]}:${realPath}`,
        },
        passthrough: real,
      };
      if (this.reader.exceedsByteBudget(metadata.size)) {
        if (this.snapshotOnly)
          throw new RangeError("Snapshot capture capacity");
        // Leave exceptional large reads to the analyzer, without retaining them.
        return fallback;
      }
      const buffer = this.reader.read(absolute, real, metadata);
      return {
        probe: {
          kind: "file",
          path: identifier,
          digest: sha256Hex(buffer),
          realPath: `${allowed[0]}:${realPath || "."}`,
        },
        text: decodeSource(this.snapshotOnly ? Buffer.from(buffer) : buffer),
        ...(this.snapshotOnly ? { bytes: buffer } : {}),
      };
    } catch (error) {
      if (fallback === undefined)
        return this.unreadableEntry(absolute, identifier, {
          // A dangling symlink is present, and cannot be recorded as absent.
          missing: link === undefined && isMissingPathError(error),
        });
      this.recordPassthroughFailure(absolute, fallback);
      if (this.snapshotOnly) throw error;
      return fallback;
    }
  }

  private directoryOrDeniedEntry(
    identifier: string,
    real: string,
    isLink: boolean,
    isDirectory: boolean,
  ): CapturedEntry {
    const scopeRoot = this.roots.directory(identifier.split(":")[0]!) ?? "";
    const observed =
      this.snapshotOnly && contained(scopeRoot, real)
        ? this.roots.identify(real)
        : real;
    return {
      probe: {
        kind: "entry",
        path: identifier,
        entryType: isDirectory ? "directory" : "denied",
        identity: sha256Hex(
          `${observed}:${String(isLink)}:${String(isDirectory)}`,
        ),
      },
    };
  }

  private recordPassthroughFailure(
    absolute: string,
    fallback: CapturedEntry,
  ): void {
    if (canonical(absolute) !== fallback.passthrough)
      this.failures.fail({ reason: "inputs-changed" });
    this.failures.fail({
      reason: "unreadable-input",
      lookup: fallback.probe.path,
    });
  }

  private unreadableEntry(
    absolute: string,
    identifier: string,
    { missing }: { readonly missing: boolean },
  ): CapturedEntry {
    if (missing && this.roots.supportedAbsence(absolute))
      return { probe: { kind: "missing", path: identifier } };
    this.failures.fail({ reason: "unreadable-input", lookup: identifier });
    return {
      probe: {
        kind: "entry",
        path: identifier,
        entryType: "denied",
        identity: sha256Hex("unsupported"),
      },
      unavailable: !existsSync(absolute),
    };
  }
}
