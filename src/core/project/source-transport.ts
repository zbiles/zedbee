import { normalizeRepositoryPath } from "../../shared/repository-path.js";
import type {
  SnapshotRegistry,
  SnapshotRegistryEntry,
} from "./snapshot-registry.js";
import {
  type AnalysisSourceCapture,
  Capture,
  type RootInput,
  currentSourceCapture,
} from "./source-capture.js";
import {
  type AnalysisSourceCaptureTransport,
  validateSourceTransport,
} from "./source-transport-validation.js";

/** Fixed nested analyzer workers inherit only the existing trusted capture. */
export function exportCurrentAnalysisSourceCapture():
  AnalysisSourceCaptureTransport | undefined {
  const owner = currentSourceCapture();
  return owner === undefined ? undefined : exportAnalysisSourceCapture(owner);
}

/** A transport capacity bypass releases the caller's ordinary capture too. */
export function exportAnalysisSourceCapture(
  capture: AnalysisSourceCapture,
): AnalysisSourceCaptureTransport | undefined {
  if (!(capture instanceof Capture) || capture.closed)
    throw new TypeError("Invalid source capture owner.");
  const groups = new Map<RootInput, string[]>();
  for (const [alias, root] of capture.roots) {
    const aliases = groups.get(root) ?? [];
    aliases.push(alias);
    groups.set(root, aliases);
  }
  const value: AnalysisSourceCaptureTransport = {
    version: 1,
    roots: [...groups].map(([root, aliases]) => ({
      aliases,
      snapshotRoot: root.registry.snapshotRoot,
      entries: root.registry.entries(),
      files: [...root.files],
    })),
  };
  try {
    validateSourceTransport(value);
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
  return value;
}

function copyEntry(entry: SnapshotRegistryEntry): SnapshotRegistryEntry {
  return Object.freeze({
    ...entry,
    lexicalIdentity: Object.freeze({ ...entry.lexicalIdentity }),
    targetIdentity: Object.freeze({ ...entry.targetIdentity }),
  });
}

function importRoot(
  root: AnalysisSourceCaptureTransport["roots"][number],
): RootInput {
  const files = new Map(
    root.files.map(([path, input]) => [
      path,
      Object.freeze({
        ...input,
        entry: input.entry === undefined ? undefined : copyEntry(input.entry),
      }),
    ]),
  );
  const entries = Object.freeze(root.entries.map(copyEntry));
  const exact = new Map(entries.map((item) => [item.repositoryPath, item]));
  const registry: SnapshotRegistry = Object.freeze({
    snapshotRoot: root.snapshotRoot,
    exact: (path: string) => exact.get(normalizeRepositoryPath(path)),
    resolve: (path: string) => {
      const normalized = normalizeRepositoryPath(path).replace(/^\.\//u, "");
      return files.get(normalized)?.entry ?? exact.get(normalized);
    },
    entries: () => entries,
  });
  return { files, registry };
}

export function importAnalysisSourceCapture(
  value: unknown,
): AnalysisSourceCapture {
  validateSourceTransport(value);
  const owner = new Capture();
  for (const root of value.roots) {
    const input = importRoot(root);
    for (const alias of root.aliases) owner.roots.set(alias, input);
  }
  return owner;
}
