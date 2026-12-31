import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { compareCodeUnits } from "../../../shared/compare.js";
import {
  CaptureFailures,
  type DependencyCaptureFailure,
} from "./capture-failure.js";
import { readUncaptured } from "./dependency-files.js";
import {
  isInstalledDependencyPath,
  sanitizeDependencyInputManifest,
} from "./dependency-inputs.js";
import type { DependencyInputManifest } from "../contract/dependency-manifest.js";
import {
  DependencyRoots,
  type DependencyCaptureContext,
  type SnapshotOnly,
} from "./dependency-roots.js";
import { EntryCapture } from "./entry-capture.js";
import { ProbeStore, type DirectoryListing } from "./probe-store.js";

/** One collect owns this view; callers may share it across sides and programs. */
export class CapturedDependencies {
  private readonly failures = new CaptureFailures();
  private readonly store = new ProbeStore(this.failures);
  private readonly roots: DependencyRoots;
  private readonly entries: EntryCapture;

  constructor(
    readonly context: DependencyCaptureContext,
    readonly snapshotOnly: SnapshotOnly = false,
    useCapturedSources = true,
  ) {
    this.roots = new DependencyRoots(context, snapshotOnly);
    this.entries = new EntryCapture(
      { roots: this.roots, failures: this.failures, store: this.store },
      snapshotOnly,
      useCapturedSources,
    );
  }

  /** The bounded first cause. A lookup may be shown only as a checked label. */
  failure(): DependencyCaptureFailure | undefined {
    return this.failures.first;
  }

  fileExists(path: string): boolean {
    return this.entries.capture(path).probe.kind === "file";
  }

  /** Used by the snapshot-only Knip guard; links and denied entries are present. */
  assertMissing(path: string): void {
    if (this.entries.capture(path).probe.kind !== "missing")
      throw new TypeError(
        "Dead-code dependency resolution escaped the snapshot",
      );
  }

  /** Exact captured bytes for the controlled Knip filesystem. Never passthrough. */
  readBytes(path: string, expectedCanonicalPath?: string): Buffer {
    if (!this.snapshotOnly) throw new TypeError("Snapshot capture required");
    const entry = this.entries.capture(path);
    if (entry.bytes === undefined)
      throw new TypeError("Unavailable snapshot bytes");
    if (
      expectedCanonicalPath !== undefined &&
      (entry.probe.kind !== "file" ||
        entry.probe.realPath !== this.roots.identify(expectedCanonicalPath))
    )
      throw new TypeError("Snapshot link changed during capture");
    return entry.bytes;
  }

  packageFileExists(path: string): boolean {
    const probe = this.entries.capture(path).probe;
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
    const entry = this.entries.capture(path);
    return this.failure() === undefined && entry.passthrough === undefined
      ? entry.text
      : undefined;
  }

  readFile(path: string): string | undefined {
    const entry = this.entries.capture(path);
    if (entry.passthrough === undefined) return entry.text;
    return readUncaptured(
      path,
      (real) => this.roots.allowedRoot(real) !== undefined,
    );
  }

  directoryExists(path: string): boolean {
    const probe = this.entries.capture(path).probe;
    return probe.kind === "entry" && probe.entryType === "directory";
  }

  /** The repository's own folder that a package link leads to, if it does. */
  repositoryFolder(path: string): string | undefined {
    const { probe } = this.entries.capture(path);
    return probe.kind === "entry" && probe.entryType === "directory"
      ? this.roots.repositoryFolder(path)
      : undefined;
  }

  /** Preserve the compiler's logical realpath behavior while observing link identity. */
  realpath(path: string): string {
    this.entries.capture(path);
    return resolve(path);
  }

  directoryEntries(path: string): DirectoryListing["names"] {
    const absolute = resolve(path);
    const captured = this.entries.capture(absolute);
    const identifier = captured.probe.path;
    const previous = this.store.listing(identifier);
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
      return this.store.addListing(identifier, entry, names)?.names ?? names;
    } catch (error) {
      this.failures.fail({ reason: "unreadable-input", lookup: identifier });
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
    if (this.failures.first !== undefined) return undefined;
    try {
      return sanitizeDependencyInputManifest({
        version: 1,
        roots: this.roots.identity,
        probes: this.store
          .probes()
          .sort((a, b) =>
            `${a.path}:${a.kind}` < `${b.path}:${b.kind}` ? -1 : 1,
          ),
      });
    } catch {
      this.failures.fail({ reason: "invalid-manifest" });
      return undefined;
    }
  }

  private matches(manifest: DependencyInputManifest): boolean {
    try {
      const safe = sanitizeDependencyInputManifest(manifest);
      if (safe.roots !== this.roots.identity) return false;
      for (const probe of safe.probes) {
        const path = this.roots.path(probe.path);
        if (probe.kind === "directory") this.directoryEntries(path);
        else this.entries.capture(path);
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
    snapshotOnly: SnapshotOnly = false,
  ): boolean {
    return new CapturedDependencies(context, snapshotOnly, false).matches(
      manifest,
    );
  }
}

export function validateDependencyInputs(
  manifest: DependencyInputManifest | undefined,
  context: DependencyCaptureContext,
  snapshotOnly: SnapshotOnly = false,
): boolean {
  return (
    manifest !== undefined &&
    CapturedDependencies.validate(manifest, context, snapshotOnly)
  );
}
