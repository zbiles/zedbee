import { createHash } from "node:crypto";
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import { ServiceUnavailableError } from "../../../core/platform/service-unavailable.js";
import { LIMITS } from "../../../shared/settings/limits.js";

/** Reserve before opening/reading. Failed acquisitions never reuse a budget. */
function reserveBudget(
  budget: BigInt64Array<SharedArrayBuffer>,
  size: bigint,
): void {
  let used = Atomics.load(budget, 0);
  while (true) {
    if (used < 0n || used + size > 2n * 1024n ** 3n)
      throw new ServiceUnavailableError();
    const actual = Atomics.compareExchange(budget, 0, used, used + size);
    if (actual === used) return;
    used = actual;
  }
}

function readReserved(
  file: number,
  size: bigint,
  collect: boolean,
): { hash: string; bytes: number; parts: Buffer[] } {
  const hash = createHash("sha256"),
    parts: Buffer[] = [];
  let bytes = 0;
  const buffer = Buffer.allocUnsafe(LIMITS.files.readChunkBytes);
  while (BigInt(bytes) < size) {
    // A concurrent growth must not read beyond the reserved size; final
    // descriptor/path observations still reject any observed mutation.
    const length = Math.min(buffer.length, Number(size) - bytes);
    const bytesRead = readSync(file, buffer, 0, length, null);
    if (!bytesRead) break;
    bytes += bytesRead;
    if (BigInt(bytes) > size) throw new ServiceUnavailableError();
    hash.update(buffer.subarray(0, bytesRead));
    if (collect) parts.push(Buffer.from(buffer.subarray(0, bytesRead)));
  }
  return { hash: hash.digest("hex"), bytes, parts };
}

export function sameFileState(
  before: BigIntStats,
  observed: BigIntStats,
): boolean {
  return (
    observed.dev === before.dev &&
    observed.ino === before.ino &&
    observed.size === before.size &&
    observed.mtimeNs === before.mtimeNs &&
    observed.ctimeNs === before.ctimeNs
  );
}

/** Hashes one regular file, refusing links and files that change meanwhile. */
export function hashFile(
  path: string,
  collect = false,
  observed?: Map<string, BigIntStats>,
  budget?: BigInt64Array<SharedArrayBuffer>,
): { hash: string; text?: string; bytes: number } {
  const before = lstatSync(path, { bigint: true });
  const limit = collect
    ? LIMITS.service.installedManifestBytes
    : LIMITS.service.installedFileBytes;
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.size > BigInt(limit)
  )
    throw new ServiceUnavailableError();
  if (budget) reserveBudget(budget, before.size);
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(file, { bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino)
      throw new ServiceUnavailableError();
    const { hash, bytes, parts } = readReserved(file, before.size, collect);
    const after = lstatSync(path, { bigint: true }),
      final = fstatSync(file, { bigint: true });
    if (!sameFileState(before, after) || !sameFileState(before, final))
      throw new ServiceUnavailableError();
    if (BigInt(bytes) !== before.size) throw new ServiceUnavailableError();
    observed?.set(path, before);
    return {
      hash,
      bytes,
      ...(collect ? { text: Buffer.concat(parts).toString("utf8") } : {}),
    };
  } finally {
    closeSync(file);
  }
}

export function hashIdentityFiles(
  files: readonly string[],
  budget: BigInt64Array<SharedArrayBuffer>,
) {
  const observed = new Map<string, BigIntStats>();
  const hashes = files.map(
    (path) => hashFile(path, false, observed, budget).hash,
  );
  return { hashes, observed };
}

export function validateIdentityObservations(
  observed: Map<string, BigIntStats>,
): void {
  for (const [path, before] of observed) {
    const after = lstatSync(path, { bigint: true });
    if (before.mode !== after.mode || !sameFileState(before, after))
      throw new ServiceUnavailableError();
  }
}
