import { LIMITS } from "../settings/limits.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import {
  canonicalizeSnapshotRoot,
  ContainedFileSizeError,
  isContainedPath,
  normalizeRepositoryPath,
  readContainedBytes,
} from "./read-json.js";
import {
  captureSnapshotRegistry,
  type SnapshotRegistry,
  type SnapshotRegistryEntry,
} from "./snapshot-registry.js";
import { hasEmptyOrDotSegment } from "../shared/repository-path.js";

export interface AnalysisSourceCapture {
  close(): Promise<void>;
}
export interface AnalysisSourceSelection {
  readonly snapshotRoot: string;
  readonly paths: readonly string[];
}

export interface CapturedSourceInput {
  readonly entry: SnapshotRegistryEntry | undefined;
  readonly text: string | undefined;
  readonly byteLength: number;
  readonly validUtf8: boolean | undefined;
  readonly digest: string | undefined;
}

interface RootInput {
  readonly registry: SnapshotRegistry;
  readonly files: Map<string, CapturedSourceInput>;
}

class Capture implements AnalysisSourceCapture {
  closed = false;
  readonly roots = new Map<string, RootInput>();
  async close(): Promise<void> {
    this.closed = true;
    for (const root of this.roots.values()) root.files.clear();
    this.roots.clear();
  }
}
const current = new AsyncLocalStorage<Capture>();

/** Acquire a new immutable view, even when called inside an older view.
 * A capacity bypass returns no partial owner. Ordinary trust/read errors reject.
 */
export async function captureAnalysisSources(
  selections: readonly AnalysisSourceSelection[],
): Promise<AnalysisSourceCapture | undefined> {
  if (
    !Array.isArray(selections) ||
    selections.some(
      (selection) =>
        !selection ||
        typeof selection.snapshotRoot !== "string" ||
        !Array.isArray(selection.paths) ||
        selection.paths.some((path: unknown) => typeof path !== "string") ||
        Object.keys(selection).some(
          (key) => !["snapshotRoot", "paths"].includes(key),
        ),
    )
  )
    throw new TypeError("Invalid source selections.");
  if (
    selections.length > LIMITS.sourceCapture.files ||
    selections.reduce((sum, selection) => sum + selection.paths.length, 0) >
      LIMITS.sourceCapture.files
  )
    return undefined;
  if (
    selections.reduce(
      (sum, selection) =>
        sum +
        selection.snapshotRoot.length +
        selection.paths.reduce(
          (length: number, path: string) => length + path.length,
          0,
        ),
      0,
    ) > LIMITS.sourceCapture.pathBytes
  )
    return undefined;
  selections = selections.map((selection) => ({
    snapshotRoot: selection.snapshotRoot,
    paths: [...selection.paths],
  }));
  const grouped = new Map<
    string,
    { paths: Set<string>; aliases: Set<string> }
  >();
  for (const selection of selections) {
    const root = await canonicalizeSnapshotRoot(selection.snapshotRoot);
    let group = grouped.get(root);
    if (group === undefined) {
      group = { paths: new Set(), aliases: new Set([root]) };
      grouped.set(root, group);
    }
    group.aliases.add(resolve(selection.snapshotRoot));
    for (const path of selection.paths) group.paths.add(path);
  }
  const owner = new Capture();
  let acquired = false;
  let totalBytes = 0;
  try {
    for (const [root, group] of grouped) {
      const registry = await captureSnapshotRegistry(root, [...group.paths]);
      const input: RootInput = { registry, files: new Map() };
      for (const alias of group.aliases) owner.roots.set(alias, input);
      for (const path of group.paths) {
        const entry = registry.resolve(path);
        let text: string | undefined;
        let digest: string | undefined;
        let byteLength = 0;
        let validUtf8: boolean | undefined;
        if (entry?.targetKind === "file") {
          // This raw checked read deliberately does not consult the active view.
          const bytes = await readContainedBytes(registry, path, {
            maxBytes: Math.min(
              LIMITS.sourceCapture.fileBytes,
              LIMITS.sourceCapture.totalBytes - totalBytes,
            ),
          });
          byteLength = bytes.length;
          totalBytes += byteLength;
          validUtf8 = isUtf8(bytes);
          text = bytes.toString("utf8");
          digest = createHash("sha256").update(bytes).digest("hex");
        }
        input.files.set(
          path,
          Object.freeze({ entry, text, byteLength, digest, validUtf8 }),
        );
      }
    }
    acquired = true;
    return owner;
  } catch (error) {
    if (error instanceof ContainedFileSizeError) return undefined;
    throw error;
  } finally {
    if (!acquired) await owner.close();
  }
}

export async function withAnalysisSourceCapture<T>(
  capture: AnalysisSourceCapture,
  run: () => Promise<T>,
): Promise<T> {
  if (!(capture instanceof Capture))
    throw new TypeError("Invalid source capture owner.");
  if (capture.closed) throw new Error("Source capture is closed.");
  return current.run(capture, async () => {
    const result = await run();
    if (capture.closed) throw new Error("Source capture is closed.");
    return result;
  });
}

function activeRoot(root: string): RootInput | undefined {
  const owner = current.getStore();
  if (owner?.closed) throw new Error("Source capture is closed.");
  return owner?.roots.get(resolve(root));
}

/** Undefined means unselected; a selected missing entry is a captured absence. */
export function capturedSourceInput(
  root: string,
  path: string,
): CapturedSourceInput | undefined {
  return activeRoot(root)?.files.get(path);
}

/** Never substitute a partial view for a whole-tree or unselected inventory. */
export function capturedSourceRegistry(
  root: string,
  paths: readonly string[],
): SnapshotRegistry | undefined {
  const input = activeRoot(root);
  return input !== undefined && paths.every((path) => input.files.has(path))
    ? input.registry
    : undefined;
}

/** Selected logical paths only, never a replacement for a complete inventory. */
export function capturedSourcePaths(root: string): readonly string[] {
  return Object.freeze([...(activeRoot(root)?.files.keys() ?? [])]);
}

export function hasAnalysisSourceCapture(): boolean {
  const owner = current.getStore();
  if (owner?.closed) throw new Error("Source capture is closed.");
  return owner !== undefined;
}

/** Fixed nested analyzer workers inherit only the existing trusted capture. */
export function exportCurrentAnalysisSourceCapture():
  AnalysisSourceCaptureTransport | undefined {
  const owner = current.getStore();
  return owner === undefined ? undefined : exportAnalysisSourceCapture(owner);
}

/** Internal trusted-owner IPC only. Service clients send selections, never this. */
export interface AnalysisSourceCaptureTransport {
  readonly version: 1;
  readonly roots: readonly {
    readonly aliases: readonly string[];
    readonly snapshotRoot: string;
    readonly entries: readonly SnapshotRegistryEntry[];
    readonly files: readonly (readonly [string, CapturedSourceInput])[];
  }[];
}

function fields(
  value: unknown,
  allowed: readonly string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => allowed.includes(key))
  );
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

const ENTRY_FIELDS = [
  "repositoryPath",
  "absolutePath",
  "canonicalPath",
  "kind",
  "targetKind",
  "lexicalIdentity",
  "targetIdentity",
] as const;
const FILE_FIELDS = [
  "entry",
  "text",
  "byteLength",
  "digest",
  "validUtf8",
] as const;
const ROOT_FIELDS = ["aliases", "snapshotRoot", "entries", "files"] as const;

/** Running totals shared by every check of one transport value. */
interface TransportBudget {
  metadataUnits: number;
  rawBytes: number;
  selections: number;
  entries: number;
}

function invalidTransport(): never {
  throw new TypeError("Invalid source capture transport.");
}

function transportCapacity(): never {
  throw new RangeError("Source transport capacity.");
}

function transportString(
  budget: TransportBudget,
  item: unknown,
): item is string {
  if (typeof item !== "string" || item.includes("\0")) return false;
  budget.metadataUnits += item.length;
  if (budget.metadataUnits > LIMITS.sourceCapture.metadataUnits)
    transportCapacity();
  return true;
}

function transportIdentity(item: unknown): boolean {
  return (
    fields(item, ["device", "inode"]) &&
    typeof item.device === "bigint" &&
    typeof item.inode === "bigint" &&
    item.device >= 0n &&
    item.device <= 0xffffffffffffffffn &&
    item.inode >= 0n &&
    item.inode <= 0xffffffffffffffffn
  );
}

function transportEntry(
  budget: TransportBudget,
  item: unknown,
  root: string,
): item is SnapshotRegistryEntry {
  if (
    !fields(item, ENTRY_FIELDS) ||
    !transportString(budget, item.repositoryPath) ||
    !transportString(budget, item.absolutePath) ||
    !transportString(budget, item.canonicalPath)
  )
    return false;
  return (
    (item.repositoryPath === "." ||
      (!item.repositoryPath.includes("\\") &&
        !hasEmptyOrDotSegment(item.repositoryPath))) &&
    ["directory", "file", "symlink"].includes(item.kind as string) &&
    ["directory", "file"].includes(item.targetKind as string) &&
    transportIdentity(item.lexicalIdentity) &&
    transportIdentity(item.targetIdentity) &&
    isAbsolute(item.absolutePath) &&
    isAbsolute(item.canonicalPath) &&
    isContainedPath(root, item.absolutePath) &&
    isContainedPath(root, item.canonicalPath) &&
    resolve(root, item.repositoryPath) === item.absolutePath
  );
}

function isTransportFilePath(path: string, root: string): boolean {
  return (
    path.length !== 0 &&
    !path.includes("\\") &&
    !hasEmptyOrDotSegment(path) &&
    isContainedPath(root, resolve(root, path))
  );
}

function isTransportByteLength(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= LIMITS.sourceCapture.fileBytes
  );
}

function validateTransportContent(
  file: Record<string, unknown>,
  byteLength: number,
  isFile: boolean,
): void {
  if (!isFile) {
    if (
      file.validUtf8 !== undefined ||
      file.text !== undefined ||
      file.digest !== undefined ||
      byteLength !== 0
    )
      invalidTransport();
    return;
  }
  if (
    typeof file.validUtf8 !== "boolean" ||
    typeof file.text !== "string" ||
    file.text.length > byteLength ||
    typeof file.digest !== "string" ||
    !/^[a-f0-9]{64}$/u.test(file.digest)
  )
    invalidTransport();
}

function validateTransportFile(
  budget: TransportBudget,
  pair: unknown,
  root: string,
  paths: Set<string>,
): void {
  if (!Array.isArray(pair) || pair.length !== 2) return invalidTransport();
  const path: unknown = pair[0];
  const file: unknown = pair[1];
  if (
    !transportString(budget, path) ||
    paths.has(path) ||
    !fields(file, FILE_FIELDS)
  )
    return invalidTransport();
  if (!isTransportFilePath(path, root)) return invalidTransport();
  paths.add(path);
  const byteLength = file.byteLength;
  if (!isTransportByteLength(byteLength)) return invalidTransport();
  budget.rawBytes += byteLength;
  if (budget.rawBytes > LIMITS.sourceCapture.totalBytes) transportCapacity();
  const entry = file.entry;
  if (entry === undefined)
    return validateTransportContent(file, byteLength, false);
  if (!transportEntry(budget, entry, root) || entry.repositoryPath !== path)
    return invalidTransport();
  validateTransportContent(file, byteLength, entry.targetKind === "file");
}

function validateTransportAliases(
  budget: TransportBudget,
  rootAliases: readonly unknown[],
  aliases: Set<string>,
): void {
  for (const alias of rootAliases) {
    if (
      !transportString(budget, alias) ||
      !isAbsolute(alias) ||
      aliases.has(alias)
    )
      return invalidTransport();
    aliases.add(alias);
  }
}

function validateTransportEntries(
  budget: TransportBudget,
  rootEntries: readonly unknown[],
  snapshotRoot: string,
): void {
  const entryPaths = new Set<string>();
  for (const item of rootEntries) {
    if (
      !transportEntry(budget, item, snapshotRoot) ||
      entryPaths.has(item.repositoryPath)
    )
      return invalidTransport();
    entryPaths.add(item.repositoryPath);
  }
  if (!entryPaths.has(".")) return invalidTransport();
}

function validateTransportRoot(
  budget: TransportBudget,
  root: unknown,
  aliases: Set<string>,
): void {
  if (
    !fields(root, ROOT_FIELDS) ||
    !transportString(budget, root.snapshotRoot) ||
    !isAbsolute(root.snapshotRoot) ||
    !Array.isArray(root.aliases) ||
    !Array.isArray(root.entries) ||
    !Array.isArray(root.files)
  )
    return invalidTransport();
  const snapshotRoot: string = root.snapshotRoot;
  const rootAliases: unknown[] = root.aliases;
  const rootEntries: unknown[] = root.entries;
  const rootFiles: unknown[] = root.files;
  if (
    rootAliases.length > LIMITS.sourceCapture.files ||
    (budget.entries += rootEntries.length) > LIMITS.sourceCapture.entries ||
    (budget.selections += rootFiles.length) > LIMITS.sourceCapture.files
  )
    transportCapacity();
  validateTransportAliases(budget, rootAliases, aliases);
  if (!rootAliases.includes(snapshotRoot)) return invalidTransport();
  validateTransportEntries(budget, rootEntries, snapshotRoot);
  const paths = new Set<string>();
  for (const pair of rootFiles)
    validateTransportFile(budget, pair, snapshotRoot, paths);
}

function validateSourceTransport(
  value: unknown,
): asserts value is AnalysisSourceCaptureTransport {
  if (
    !fields(value, ["version", "roots"]) ||
    value.version !== 1 ||
    !Array.isArray(value.roots)
  )
    return invalidTransport();
  const roots: unknown[] = value.roots;
  const budget: TransportBudget = {
    metadataUnits: 0,
    rawBytes: 0,
    selections: 0,
    entries: 0,
  };
  if (roots.length > LIMITS.sourceCapture.files) transportCapacity();
  const aliases = new Set<string>();
  for (const root of roots) validateTransportRoot(budget, root, aliases);
}

export function importAnalysisSourceCapture(
  value: unknown,
): AnalysisSourceCapture {
  validateSourceTransport(value);
  const owner = new Capture();
  const copyEntry = (entry: SnapshotRegistryEntry): SnapshotRegistryEntry =>
    Object.freeze({
      ...entry,
      lexicalIdentity: Object.freeze({ ...entry.lexicalIdentity }),
      targetIdentity: Object.freeze({ ...entry.targetIdentity }),
    });
  for (const root of value.roots) {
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
    const input = { files, registry };
    for (const alias of root.aliases) owner.roots.set(alias, input);
  }
  return owner;
}
