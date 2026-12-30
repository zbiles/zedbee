import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../core/project/types.js";
import {
  ConfigurationDiscovery,
  type CompilerConfigurationInputs,
} from "./configuration-discovery.js";

type ConfigurationInputResolver = (
  workspace: WorkspaceInspection,
) => Promise<CompilerConfigurationInputs>;

export function createCompilerConfigurationInputResolver(
  snapshotRoot: string,
  signal?: AbortSignal,
): ConfigurationInputResolver {
  const discovery = new ConfigurationDiscovery(snapshotRoot, true, signal);
  return (workspace) => discovery.resolve(workspace);
}

// Cache by immutable selected inspection, never by reusable filesystem path.
const resolvers = new WeakMap<
  RepositoryInspection,
  ConfigurationInputResolver
>();

const signalResolvers = new WeakMap<AbortSignal, typeof resolvers>();

export function compilerConfigurationInputsForInspection(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  signal?: AbortSignal,
): Promise<CompilerConfigurationInputs> {
  signal?.throwIfAborted();
  const cache =
    signal === undefined
      ? resolvers
      : (signalResolvers.get(signal) ?? new WeakMap());
  if (signal !== undefined) signalResolvers.set(signal, cache);
  let resolver = cache.get(inspection);
  if (resolver === undefined) {
    resolver = createCompilerConfigurationInputResolver(
      inspection.snapshotRoot,
      signal,
    );
    cache.set(inspection, resolver);
  }
  return resolver(workspace);
}

/** Preserve the graph consumers' existing best-effort path-only contract. */
export function createCompilerConfigurationResolver(snapshotRoot: string) {
  const discovery = new ConfigurationDiscovery(snapshotRoot, false);
  return async (workspace: WorkspaceInspection): Promise<ReadonlySet<string>> =>
    (await discovery.resolve(workspace)).paths;
}

/** Metadata only; do not build programs or validate unrelated configurations. */
export function compilerConfigurationPaths(
  snapshotRoot: string,
  workspace: WorkspaceInspection,
): Promise<ReadonlySet<string>> {
  return createCompilerConfigurationResolver(snapshotRoot)(workspace);
}
