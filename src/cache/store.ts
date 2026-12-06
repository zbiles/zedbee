import { sanitizeScopeReason } from "../checks/scope-reason.js";
import { sanitizeComparisonContext } from "../checks/comparison-context.js";
import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:fs";
import type { Stats } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { CheckObservationSet, CheckTarget } from "../checks/adapter.js";
import { normalizeObservation } from "../attribution/fingerprint.js";
import { assertSourceSafeEntityObservation } from "../attribution/source-identity.js";
import {
  isCacheableObservationCheck,
  requiresDependencyInputs,
} from "../checks/metadata.js";
import { sanitizeCheckTarget } from "../checks/sanitize-target.js";
import { compareCodeUnits } from "../core/compare.js";
import type { Observation } from "../core/types.js";
import {
  sanitizeDependencyInputManifest,
  type DependencyInputManifest,
} from "./dependency-inputs.js";

const KEY = /^[a-f0-9]{64}$/u;
const ENTRY_SUFFIX = ".json";

const SCHEMA_VERSION = 3;

function isRealDirectory(metadata: Stats): boolean {
  return metadata.isDirectory() && !metadata.isSymbolicLink();
}

/** Only this user may be able to add or replace cache entries. */
function isPrivateDirectory(metadata: Stats): boolean {
  if (!isRealDirectory(metadata)) return false;
  if (process.platform === "win32" || process.getuid === undefined) return true;
  return metadata.uid === process.getuid() && (metadata.mode & 0o022) === 0;
}

function isRegularFile(metadata: Stats): boolean {
  return metadata.isFile() && !metadata.isSymbolicLink();
}

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

async function lstatIfPresent(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw error;
  }
}

async function unlinkIfPresent(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

export interface ObservationCache {
  get(key: string): Promise<CheckObservationSet | undefined>;
  set(key: string, value: CheckObservationSet): Promise<void>;
}

export interface ObservationCacheStoreOptions {
  readonly root: string;
  readonly maxEntries?: number;
  readonly maxBytes?: number;
}

interface CachePayload {
  readonly scopeReason?: import("../checks/scope-reason.js").ScopeReason;
  readonly comparisonContext?: import("../checks/comparison-context.js").ComparisonContext;
  readonly checkId: string;
  readonly target: CheckTarget;
  readonly baselineObservations: readonly Observation[];
  readonly targetObservations: readonly Observation[];
  readonly projectDelta?: boolean;
  readonly dependencyInputs?: DependencyInputManifest;
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function sanitizeCacheableObservationSet(
  value: CheckObservationSet,
): CachePayload {
  if (typeof value !== "object" || value === null) throw new TypeError();
  const input = value as unknown as Record<string, unknown>;
  if (
    typeof input.checkId !== "string" ||
    input.checkId.length === 0 ||
    !isCacheableObservationCheck(input.checkId) ||
    !Array.isArray(input.baselineObservations) ||
    !Array.isArray(input.targetObservations) ||
    (input.projectDelta !== undefined &&
      typeof input.projectDelta !== "boolean")
  ) {
    throw new TypeError();
  }
  const baselineObservations = input.baselineObservations.map((item) =>
    normalizeObservation(item as Observation),
  );
  const targetObservations = input.targetObservations.map((item) =>
    normalizeObservation(item as Observation),
  );
  for (const observation of [...baselineObservations, ...targetObservations])
    assertSourceSafeEntityObservation(observation);
  const dependencyInputs =
    input.dependencyInputs === undefined
      ? undefined
      : sanitizeDependencyInputManifest(input.dependencyInputs);
  if (requiresDependencyInputs(input.checkId) && dependencyInputs === undefined)
    throw new TypeError("Missing dependency inputs");
  if (
    [...baselineObservations, ...targetObservations].some(
      (observation) => observation.check !== input.checkId,
    )
  ) {
    throw new TypeError();
  }
  return Object.freeze({
    ...(input.scopeReason === undefined
      ? {}
      : { scopeReason: sanitizeScopeReason(input.scopeReason) }),
    checkId: input.checkId,
    target: sanitizeCheckTarget(input.target as CheckTarget),
    baselineObservations: Object.freeze(baselineObservations),
    targetObservations: Object.freeze(targetObservations),
    ...(input.comparisonContext === undefined
      ? {}
      : {
          comparisonContext: sanitizeComparisonContext(input.comparisonContext),
        }),
    ...(dependencyInputs === undefined ? {} : { dependencyInputs }),
    ...(input.projectDelta === undefined
      ? {}
      : { projectDelta: input.projectDelta }),
  });
}

export function defaultObservationCacheRoot(
  environment: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  const xdg = environment.XDG_CACHE_HOME;
  if (xdg !== undefined && isAbsolute(xdg)) {
    return join(xdg, "zedbee", "observations");
  }
  const localAppData = environment.LOCALAPPDATA;
  if (
    platform === "win32" &&
    localAppData !== undefined &&
    isAbsolute(localAppData)
  ) {
    return join(localAppData, "zedbee", "observations");
  }
  return platform === "darwin"
    ? join(home, "Library", "Caches", "zedbee", "observations")
    : join(home, ".cache", "zedbee", "observations");
}

export class ObservationCacheStore implements ObservationCache {
  readonly root: string;
  readonly maxEntries: number;
  readonly maxBytes: number;

  constructor(options: ObservationCacheStoreOptions) {
    this.root = options.root;
    this.maxEntries = options.maxEntries ?? 256;
    this.maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
    if (
      !Number.isSafeInteger(this.maxEntries) ||
      this.maxEntries < 1 ||
      !Number.isSafeInteger(this.maxBytes) ||
      this.maxBytes < 1024
    ) {
      throw new TypeError("Invalid cache bounds");
    }
  }

  private path(key: string): string {
    if (!KEY.test(key)) throw new TypeError("Invalid observation cache key");
    return join(this.root, `${key}${ENTRY_SUFFIX}`);
  }

  private async ensureRoot(): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    const metadata = await lstat(this.root);
    if (!isPrivateDirectory(metadata)) {
      throw new TypeError("Invalid observation cache root");
    }
  }

  private async readEntry(
    path: string,
  ): Promise<CheckObservationSet | undefined> {
    const entry = await lstat(path);
    if (!isRegularFile(entry) || entry.size > this.maxBytes) return undefined;
    const handle = await open(
      path,
      constants.O_RDONLY |
        (constants.O_NONBLOCK ?? 0) |
        (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const metadata = await handle.stat();
      if (
        !metadata.isFile() ||
        entry.dev !== metadata.dev ||
        entry.ino !== metadata.ino ||
        metadata.ino === 0 ||
        metadata.size > this.maxBytes
      )
        return undefined;
      const bytes = Buffer.alloc(metadata.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (bytesRead === 0) return undefined;
        offset += bytesRead;
      }
      const end = await handle.stat();
      if (end.size !== metadata.size || end.mtimeMs !== metadata.mtimeMs)
        return undefined;
      const envelope = JSON.parse(bytes.toString("utf8")) as Record<
        string,
        unknown
      >;
      const payloadText = JSON.stringify(envelope.payload);
      if (
        envelope.schemaVersion !== SCHEMA_VERSION ||
        typeof envelope.integrity !== "string" ||
        envelope.integrity !== digest(payloadText)
      ) {
        return undefined;
      }
      const payload = sanitizeCacheableObservationSet(
        envelope.payload as unknown as CheckObservationSet,
      );
      const now = new Date();
      await handle.utimes(now, now).catch(() => undefined);
      return payload;
    } finally {
      await handle.close();
    }
  }

  async get(key: string): Promise<CheckObservationSet | undefined> {
    try {
      const rootMetadata = await lstat(this.root);
      if (!isPrivateDirectory(rootMetadata)) return undefined;
      return await this.readEntry(this.path(key));
    } catch {
      return undefined;
    }
  }

  async set(key: string, value: CheckObservationSet): Promise<void> {
    let temporary: string | undefined;
    try {
      const payload = sanitizeCacheableObservationSet(value);
      const payloadText = JSON.stringify(payload);
      const serialized = `{"schemaVersion":${JSON.stringify(SCHEMA_VERSION)},"integrity":${JSON.stringify(digest(payloadText))},"payload":${payloadText}}\n`;
      if (Buffer.byteLength(serialized) > this.maxBytes) return;
      await this.ensureRoot();
      const destination = this.path(key);
      temporary = join(
        this.root,
        `.${key}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
      );
      await writeFile(temporary, serialized, { flag: "wx", mode: 0o600 });
      await rename(temporary, destination);
      temporary = undefined;
      await this.prune();
    } catch {
      // Cache failures never reduce scan coverage or change scan outcomes.
    } finally {
      if (temporary !== undefined) {
        await unlink(temporary).catch(() => undefined);
      }
    }
  }

  private async prune(): Promise<void> {
    const names = (await readdir(this.root)).filter(
      (name) =>
        name.endsWith(ENTRY_SUFFIX) &&
        KEY.test(name.slice(0, -ENTRY_SUFFIX.length)),
    );
    const entries = (
      await Promise.all(
        names.map(async (name) => {
          const path = join(this.root, name);
          const metadata = await lstatIfPresent(path);
          return metadata !== undefined && isRegularFile(metadata)
            ? { name, path, size: metadata.size, mtimeMs: metadata.mtimeMs }
            : undefined;
        }),
      )
    )
      .filter((entry) => entry !== undefined)
      .sort(
        (left, right) =>
          left.mtimeMs - right.mtimeMs ||
          compareCodeUnits(left.name, right.name),
      );
    let bytes = entries.reduce((total, entry) => total + entry.size, 0);
    while (entries.length > this.maxEntries || bytes > this.maxBytes) {
      const oldest = entries.shift();
      if (oldest === undefined) break;
      const metadata = await lstatIfPresent(oldest.path);
      if (metadata !== undefined && !isRegularFile(metadata)) continue;
      if (metadata !== undefined) await unlinkIfPresent(oldest.path);
      bytes -= oldest.size;
    }
  }
}
