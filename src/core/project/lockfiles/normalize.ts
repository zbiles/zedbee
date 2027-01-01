import semver from "semver";
import { isRecord } from "../../../shared/is-record.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import { inventoryError } from "./errors.js";
import type { DependencyInventory, DependencyRecord } from "./types.js";

export function normalizeLockfilePath(repositoryPath: string): string {
  try {
    return normalizeRepositoryRelativePath(repositoryPath);
  } catch {
    throw inventoryError(
      "LOCKFILE_NOT_DISCOVERED",
      "Zedbee refused a lockfile path outside the inspected snapshot.",
    );
  }
}

function lockfileLabel(formatLabel: string | undefined): string {
  return formatLabel === undefined ? "lockfile" : `${formatLabel} lockfile`;
}

export function validateLockfileInput(
  contents: string,
  repositoryPath: string,
): string {
  const lockfilePath = normalizeLockfilePath(repositoryPath);
  if (Buffer.byteLength(contents, "utf8") > LIMITS.lockfiles.bytes) {
    throw inventoryError(
      "LOCKFILE_LIMIT_EXCEEDED",
      "The lockfile exceeds Zedbee's file-size safety limit.",
    );
  }
  return lockfilePath;
}

export function validatePackageName(
  value: unknown,
  formatLabel?: string,
): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > LIMITS.lockfiles.packageNameLength ||
    /[\s\\]/u.test(value) ||
    value.startsWith(".") ||
    (value.startsWith("@")
      ? !/^@[^/]+\/[^/]+$/u.test(value)
      : value.includes("/"))
  ) {
    throw inventoryError(
      typeof value === "string" &&
        value.length > LIMITS.lockfiles.packageNameLength
        ? "LOCKFILE_LIMIT_EXCEEDED"
        : "LOCKFILE_INVALID",
      `The ${lockfileLabel(formatLabel)} contains an invalid package name.`,
    );
  }
  return value;
}

export function validateExactVersion(
  value: unknown,
  formatLabel?: string,
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw inventoryError(
      "LOCKFILE_VERSION_MISSING",
      `The ${lockfileLabel(formatLabel)} contains a package without an exact version.`,
    );
  }
  if (value.length > LIMITS.lockfiles.packageVersionLength) {
    throw inventoryError(
      "LOCKFILE_LIMIT_EXCEEDED",
      `The ${lockfileLabel(formatLabel)} contains an oversized package version.`,
    );
  }
  if (/[\s|]/u.test(value) || /^[~^<>=*]/u.test(value)) {
    throw inventoryError(
      "LOCKFILE_VERSION_INVALID",
      `The ${lockfileLabel(formatLabel)} contains a package version that is not exact.`,
    );
  }
  return value;
}

/**
 * Splits `name@rest` at the first `@` after the name, because a Git address or
 * a folder in the rest can contain one too.
 */
export function splitLocator(
  locator: string,
): { readonly name: string; readonly rest: string } | undefined {
  const delimiter = locator.indexOf("@", 1);
  return delimiter < 0
    ? undefined
    : { name: locator.slice(0, delimiter), rest: locator.slice(delimiter + 1) };
}

/**
 * A Git address or local folder has no published version to look up, and must
 * not be sent to the vulnerability service in place of one.
 */
function hasPublishedVersion({ version }: DependencyRecord): boolean {
  return semver.valid(version, { loose: true }) !== null;
}

export function validateDependencyRecordCount(
  count: number,
  formatLabel?: string,
): void {
  if (count > LIMITS.lockfiles.dependencies) {
    throw inventoryError(
      "LOCKFILE_LIMIT_EXCEEDED",
      `The ${lockfileLabel(formatLabel)} contains too many dependency records.`,
    );
  }
}

export function finalizeDependencyRecords(
  records: readonly DependencyRecord[],
): DependencyInventory {
  validateDependencyRecordCount(records.length);
  const deduplicated = new Map<string, DependencyRecord>();
  for (const candidate of records) {
    const name = validatePackageName(candidate.name);
    const version = validateExactVersion(candidate.version);
    const dependencyPath = candidate.dependencyPath;
    if (
      dependencyPath !== undefined &&
      dependencyPath.length > LIMITS.lockfiles.dependencyPathLength
    ) {
      throw inventoryError(
        "LOCKFILE_LIMIT_EXCEEDED",
        "The lockfile contains an oversized dependency path.",
      );
    }
    dependencyPath?.forEach((name) => validatePackageName(name));
    const record = Object.freeze({
      ...candidate,
      name,
      version,
      ...(dependencyPath === undefined
        ? {}
        : { dependencyPath: Object.freeze([...dependencyPath]) }),
    });
    const key = JSON.stringify([
      record.name,
      record.version,
      record.lockfilePath,
      record.importer,
      record.dependencyPath,
    ]);
    if (!deduplicated.has(key)) deduplicated.set(key, record);
  }
  const entries = [...deduplicated.values()]
    .filter(hasPublishedVersion)
    .map((record) => ({
      record,
      path: record.dependencyPath?.join("\0") ?? "",
    }));
  entries.sort(
    (left, right) =>
      compareCodeUnits(left.record.name, right.record.name) ||
      compareCodeUnits(left.record.version, right.record.version) ||
      compareCodeUnits(
        left.record.importer ?? "",
        right.record.importer ?? "",
      ) ||
      compareCodeUnits(left.path, right.path) ||
      (left.record.line ?? 0) - (right.record.line ?? 0),
  );
  return Object.freeze(entries.map(({ record }) => record));
}

export function plainRecord(
  value: unknown,
  message = "The lockfile has invalid structure.",
): Record<string, unknown> {
  if (!isRecord(value)) {
    throw inventoryError("LOCKFILE_INVALID", message);
  }
  return value;
}
