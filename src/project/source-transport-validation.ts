import { isAbsolute, resolve } from "node:path";
import { LIMITS } from "../settings/limits.js";
import {
  hasEmptyOrDotSegment,
  isContainedPath,
} from "../shared/repository-path.js";
import type { SnapshotRegistryEntry } from "./snapshot-registry.js";
import type { CapturedSourceInput } from "./source-capture.js";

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

export function validateSourceTransport(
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
