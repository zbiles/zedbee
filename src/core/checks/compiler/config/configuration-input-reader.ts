import { parse, type ParseError } from "jsonc-parser";
import { readContainedFile } from "../../../files/read-contained-file.js";
import { ContainedFileSizeError } from "../../../files/open-contained-file.js";
import type { SnapshotRegistry } from "../../../files/snapshot-registry.js";
import { captureSnapshotRegistry } from "../../../files/capture-snapshot-registry.js";
import { hasIgnoredDirectorySegment } from "../../../files/ignored-directories.js";
import { LIMITS } from "../../../../shared/settings/limits.js";

/** Reads requested config paths once each. A bounded reader stops acquiring
 * input, and reports itself exhausted, when a proof limit is reached. */
export class ConfigurationInputReader {
  private readonly files = new Map<
    string,
    Promise<SnapshotRegistry | undefined>
  >();
  private readonly configurations = new Map<string, Promise<unknown>>();
  private retainedBytes = 0;
  private allowedLookups = 0;
  exhausted = false;

  constructor(
    readonly snapshotRoot: string,
    readonly bounded: boolean,
    readonly signal?: AbortSignal,
  ) {}

  /** Call once for each workspace whose configurations will be read. */
  allowWorkspace(): void {
    this.allowedLookups += LIMITS.compilerScope.configLookups;
  }

  /** The path's own registry, or undefined unless it names a usable file. */
  file(path: string): Promise<SnapshotRegistry | undefined> {
    this.signal?.throwIfAborted();
    let pending = this.files.get(path);
    if (pending === undefined) {
      if (this.bounded && this.files.size >= this.allowedLookups) {
        this.exhausted = true;
        return Promise.resolve(undefined);
      }
      pending = this.captureFile(path);
      this.files.set(path, pending);
    }
    return pending;
  }

  /** Parsed JSONC, or undefined when the config is missing or malformed. */
  configuration(path: string): Promise<unknown> {
    let pending = this.configurations.get(path);
    if (pending === undefined) {
      pending = this.readConfiguration(path);
      this.configurations.set(path, pending);
    }
    return pending;
  }

  private async captureFile(
    path: string,
  ): Promise<SnapshotRegistry | undefined> {
    try {
      const registry = await captureSnapshotRegistry(this.snapshotRoot, [path]);
      this.signal?.throwIfAborted();
      if (
        registry
          .entries()
          .some((entry) => hasIgnoredDirectorySegment(entry.repositoryPath))
      )
        return undefined;
      return registry.resolve(path)?.targetKind === "file"
        ? registry
        : undefined;
    } catch (error) {
      // Missing, invalid and uncontained inputs cannot contribute metadata.
      // Selected analyzers remain responsible for configuration validation.
      return this.unavailable(error);
    }
  }

  private async readConfiguration(path: string): Promise<unknown> {
    try {
      const registry = await this.file(path);
      if (registry === undefined) return undefined;
      const text = await readContainedFile(
        registry,
        path,
        this.bounded ? { maxBytes: LIMITS.compilerScope.configBytes } : {},
      );
      this.signal?.throwIfAborted();
      this.retainedBytes += text.length * 2;
      if (
        this.bounded &&
        this.retainedBytes > LIMITS.compilerScope.totalConfigBytes
      ) {
        this.exhausted = true;
        return undefined;
      }
      const errors: ParseError[] = [];
      const data: unknown = parse(text, errors, { allowTrailingComma: true });
      return errors.length === 0 ? data : undefined;
    } catch (error) {
      return this.unavailable(error);
    }
  }

  private unavailable(error: unknown): undefined {
    if (this.bounded && error instanceof ContainedFileSizeError)
      this.exhausted = true;
    this.signal?.throwIfAborted();
    return undefined;
  }
}
