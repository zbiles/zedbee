import { resolve } from "node:path";
import { parse, type ParseError } from "jsonc-parser";
import { readContainedFile } from "../../../project/read-contained-file.js";
import { captureSnapshotRegistry } from "../../../project/capture-snapshot-registry.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import { isRecord } from "../../../../shared/is-record.js";
import { configCandidates } from "../config/config-candidates.js";
import {
  configExtensions,
  containedRelativeRequest,
} from "../config/config-requests.js";
import { validateConfigPaths } from "../config/config-validation.js";

export class ScopeInputLimit extends Error {}

export class UnsupportedScopeInput extends Error {}

/** Reads one snapshot's scope inputs under a shared byte budget. */
export class ScopeInputReader {
  /** Text by absolute path. */
  readonly files = new Map<string, string>();
  readonly inputPaths = new Set<string>();
  private retained = 0;

  constructor(
    readonly snapshotRoot: string,
    readonly signal?: AbortSignal,
  ) {}

  async read(path: string, limit: number): Promise<string> {
    this.signal?.throwIfAborted();
    const registry = await captureSnapshotRegistry(this.snapshotRoot, [path]);
    this.signal?.throwIfAborted();
    // Alias targets and their relative resolution can change independently. Do
    // not optimize a graph containing links, including links in parent paths.
    if (registry.entries().some((entry) => entry.kind === "symlink"))
      throw new UnsupportedScopeInput();
    const remaining = Math.floor(
      (LIMITS.compilerProof.totalBytes - this.retained) / 2,
    );
    if (remaining <= 0) throw new ScopeInputLimit();
    const text = await readContainedFile(registry, path, {
      maxBytes: Math.min(limit, remaining),
    });
    this.signal?.throwIfAborted();
    this.retained += text.length * 2;
    if (this.retained > LIMITS.compilerProof.totalBytes)
      throw new ScopeInputLimit();
    this.files.set(resolve(this.snapshotRoot, path), text);
    this.inputPaths.add(path);
    return text;
  }
}

/** The config files a workspace reaches, and how each one was reached. */
export class ScopeConfigGraph {
  readonly configs = new Map<string, Record<string, unknown>>();
  private readonly visiting = new Set<string>();
  private readonly referenced = new Set<string>();
  private readonly extended = new Set<string>();

  constructor(private readonly reader: ScopeInputReader) {}

  async load(path: string): Promise<void> {
    this.reader.signal?.throwIfAborted();
    if (this.visiting.has(path)) throw new UnsupportedScopeInput();
    if (this.configs.has(path)) return;
    if (this.configs.size >= LIMITS.compilerProof.configFiles)
      throw new ScopeInputLimit();
    const config = await this.readConfig(path);
    this.configs.set(path, config);
    this.visiting.add(path);
    for (const extension of configExtensions(config)) {
      const next = await this.locate(path, extension, "extends");
      this.extended.add(next);
      await this.load(next);
    }
    for (const ref of (config.references ?? []) as { path: unknown }[]) {
      const next = await this.locate(path, ref.path, "reference");
      this.referenced.add(next);
      await this.load(next);
    }
    this.visiting.delete(path);
  }

  /** Only inherited, so it names no files of its own to cover. */
  isInheritedHelper(path: string): boolean {
    const config = this.configs.get(path)!;
    return (
      this.extended.has(path) &&
      !this.referenced.has(path) &&
      config.files === undefined &&
      config.include === undefined &&
      config.references === undefined
    );
  }

  private async readConfig(path: string): Promise<Record<string, unknown>> {
    const text = await this.reader.read(path, LIMITS.compilerProof.configBytes);
    const errors: ParseError[] = [];
    const data: unknown = parse(text, errors, { allowTrailingComma: true });
    if (errors.length > 0 || !isRecord(data)) throw new UnsupportedScopeInput();
    validateConfigPaths(path, data);
    return data;
  }

  private async locate(
    from: string,
    request: unknown,
    kind: "extends" | "reference",
  ): Promise<string> {
    const base =
      typeof request === "string"
        ? containedRelativeRequest(from, request)
        : undefined;
    if (base === undefined) throw new UnsupportedScopeInput();
    for (const candidate of configCandidates(base, kind)) {
      this.reader.signal?.throwIfAborted();
      const registry = await captureSnapshotRegistry(this.reader.snapshotRoot, [
        candidate,
      ]);
      if (registry.resolve(candidate)?.targetKind === "file") return candidate;
    }
    throw new UnsupportedScopeInput();
  }
}
