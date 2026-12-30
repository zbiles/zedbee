import { posix } from "node:path";
import type { PackageManager } from "./types.js";

export const LOCKFILE_MANAGERS = {
  "package-lock.json": "npm",
  "npm-shrinkwrap.json": "npm",
  "pnpm-lock.yaml": "pnpm",
  "yarn.lock": "yarn",
  "bun.lock": "bun",
  "bun.lockb": "bun",
} as const satisfies Record<string, Exclude<PackageManager, "unknown">>;

export const PNPM_WORKSPACE_FILE = "pnpm-workspace.yaml";

export function lockfileManager(name: string): PackageManager | undefined {
  return Object.hasOwn(LOCKFILE_MANAGERS, name)
    ? LOCKFILE_MANAGERS[name as keyof typeof LOCKFILE_MANAGERS]
    : undefined;
}

/** The manager a package.json#packageManager value names, at any version. */
export function namedPackageManager(
  value: string,
): Exclude<PackageManager, "unknown"> | undefined {
  return LOCKFILE_PRECEDENCE.find((manager) => value.startsWith(`${manager}@`));
}

const LOCKFILE_PRECEDENCE = ["npm", "pnpm", "yarn", "bun"] as const;

function declaredPackageManager(
  value: string | undefined,
): PackageManager | undefined {
  if (value === undefined) {
    return undefined;
  }
  return /^[a-z]+@\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(
    value,
  )
    ? namedPackageManager(value)
    : undefined;
}

export function detectPackageManager(
  rootPackageManager: string | undefined,
  lockfiles: readonly string[],
): PackageManager {
  const declared = declaredPackageManager(rootPackageManager);
  if (declared !== undefined) {
    return declared;
  }
  const detected = new Set(
    lockfiles.map((path) => lockfileManager(posix.basename(path))),
  );
  return (
    LOCKFILE_PRECEDENCE.find((manager) => detected.has(manager)) ?? "unknown"
  );
}
