import { relative } from "node:path";
import type { SnapshotRegistry } from "../../../files/snapshot-registry.js";
import { LIMITS } from "../../../../shared/settings/limits.js";
import type { WorkspaceInspection } from "../../../project/types.js";
import { isRecord } from "../../../../shared/is-record.js";
import { normalizeRepositoryPath } from "../../../../shared/repository-path.js";
import { configCandidates } from "./config-candidates.js";
import {
  configExtensions,
  containedRelativeRequest,
} from "./config-requests.js";
import { ConfigurationInputReader } from "./configuration-input-reader.js";

/** One immutable inspection owns the acquisition cache. Only requested config
 * paths and their ancestors are inventoried, including canonical symlink targets.
 */
export type CompilerConfigurationInputs = Readonly<{
  paths: ReadonlySet<string>;
  complete: boolean;
  limited?: true;
}>;

interface ConfigRequest {
  readonly path: unknown;
  readonly kind: "extends" | "reference";
}

/** The files one workspace's configurations lead to, while still being found. */
interface WorkspaceWalk {
  readonly paths: Set<string>;
  /** Only lexical requests are parsed: relative extends are based on the
   * requested alias, not on the canonical target's directory. */
  readonly parsed: Set<string>;
  readonly pending: string[];
  complete: boolean;
}

function hasUnsupportedEntries(
  config: Record<string, unknown>,
  extensions: readonly unknown[],
): boolean {
  // Package-based extends are resolved by the compiler/dependency boundary.
  // Metadata discovery cannot prove their input closure complete.
  return (
    extensions.some(
      (extension) =>
        typeof extension !== "string" || !extension.startsWith("."),
    ) ||
    (config.references !== undefined && !Array.isArray(config.references))
  );
}

function configRequests(
  config: Record<string, unknown>,
  extensions: readonly unknown[],
): ConfigRequest[] {
  const references: unknown[] = Array.isArray(config.references)
    ? config.references
    : [];
  return [
    ...extensions
      .filter(
        (extension) =>
          typeof extension === "string" && extension.startsWith("."),
      )
      .map((path) => ({ path, kind: "extends" as const })),
    ...references.map((reference) => ({
      path:
        typeof reference === "object" &&
        reference !== null &&
        "path" in reference
          ? reference.path
          : undefined,
      kind: "reference" as const,
    })),
  ];
}

/** Finds every config file a workspace reaches, sharing reads between the
 * workspaces of one snapshot. Each workspace adds its own budget, so a large
 * repository is not mistaken for a runaway configuration. */
export class ConfigurationDiscovery {
  private readonly reader: ConfigurationInputReader;
  private readonly workspaces = new WeakMap<
    WorkspaceInspection,
    Promise<CompilerConfigurationInputs>
  >();

  constructor(snapshotRoot: string, bounded: boolean, signal?: AbortSignal) {
    this.reader = new ConfigurationInputReader(snapshotRoot, bounded, signal);
  }

  resolve(
    workspace: WorkspaceInspection,
  ): Promise<CompilerConfigurationInputs> {
    let pending = this.workspaces.get(workspace);
    if (pending === undefined) {
      pending = this.discover(workspace);
      this.workspaces.set(workspace, pending);
    }
    return pending;
  }

  private async discover(
    workspace: WorkspaceInspection,
  ): Promise<CompilerConfigurationInputs> {
    const { reader } = this;
    reader.signal?.throwIfAborted();
    if (
      reader.bounded &&
      workspace.tsconfigPaths.length > LIMITS.compilerProof.configFiles
    )
      return Object.freeze({
        paths: new Set<string>(),
        complete: false,
        limited: true,
      });
    reader.allowWorkspace();
    const paths = new Set<string>(workspace.tsconfigPaths);
    const walk: WorkspaceWalk = {
      paths,
      parsed: new Set<string>(),
      pending: [...paths],
      complete: true,
    };
    while (walk.pending.length > 0) {
      reader.signal?.throwIfAborted();
      if (
        reader.bounded &&
        (walk.parsed.size >= LIMITS.compilerProof.configFiles ||
          reader.exhausted)
      ) {
        reader.exhausted = true;
        break;
      }
      const path = walk.pending.pop()!;
      if (walk.parsed.has(path)) continue;
      walk.parsed.add(path);
      await this.visitConfig(walk, path);
    }
    return Object.freeze({
      paths,
      complete: walk.complete && !reader.exhausted,
      ...(reader.exhausted ? { limited: true as const } : {}),
    });
  }

  private async visitConfig(walk: WorkspaceWalk, path: string): Promise<void> {
    this.recordEntries(walk, await this.reader.file(path));
    const config = await this.reader.configuration(path);
    if (!isRecord(config)) {
      walk.complete = false;
      return;
    }
    const extensions = configExtensions(config);
    if (hasUnsupportedEntries(config, extensions)) walk.complete = false;
    for (const request of configRequests(config, extensions)) {
      this.reader.signal?.throwIfAborted();
      if (this.reader.exhausted) return;
      if (!(await this.followRequest(walk, path, request)))
        walk.complete = false;
    }
  }

  private recordEntries(
    walk: WorkspaceWalk,
    registry: SnapshotRegistry | undefined,
  ): void {
    for (const entry of registry?.entries() ?? []) {
      if (entry.kind === "symlink") walk.paths.add(entry.repositoryPath);
      if (entry.targetKind === "file") {
        walk.paths.add(entry.repositoryPath);
        walk.paths.add(
          normalizeRepositoryPath(
            relative(this.reader.snapshotRoot, entry.canonicalPath),
          ),
        );
      }
    }
  }

  /** Queues the config a request names. False when none can be found. */
  private async followRequest(
    walk: WorkspaceWalk,
    from: string,
    { path: request, kind }: ConfigRequest,
  ): Promise<boolean> {
    if (typeof request !== "string") return false;
    const base = containedRelativeRequest(from, request);
    if (base === undefined) return false;
    for (const candidate of configCandidates(base, kind)) {
      this.reader.signal?.throwIfAborted();
      if ((await this.reader.file(candidate)) === undefined) {
        if (this.reader.bounded) walk.paths.add(candidate);
        continue;
      }
      walk.paths.add(candidate);
      if (!walk.parsed.has(candidate)) walk.pending.push(candidate);
      return true;
    }
    return false;
  }
}
