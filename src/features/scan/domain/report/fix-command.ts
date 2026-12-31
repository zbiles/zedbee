import { normalizeManagedAutomaticFix } from "../../../../core/findings/attribution/fingerprint.js";
import { normalizeRepositoryRelativePath } from "../../../../shared/repository-path.js";
import type { ManagedAutomaticFix } from "../../../../core/findings/types.js";

/** Validate a repo-relative installed CLI before using it in user-facing commands. */
export function installedCliPath(
  installedCliCommand?: readonly string[],
): string | undefined {
  if (
    installedCliCommand?.length !== 2 ||
    installedCliCommand[0] !== "node" ||
    !installedCliCommand[1]?.startsWith("./")
  )
    return undefined;
  const path = installedCliCommand[1];
  try {
    return `./${normalizeRepositoryRelativePath(path)}` === path
      ? path
      : undefined;
  } catch {
    return undefined;
  }
}

export function shellQuotePath(path: string, alwaysQuote = false): string {
  if (!alwaysQuote && /^[a-zA-Z0-9_./-]+$/u.test(path)) return path;
  return `'${path.replaceAll("'", "'\\''")}'`;
}

/** Bind only validated managed fix actions to the host's installed CLI. */
export function fixCommandArguments(
  automaticFix: ManagedAutomaticFix,
  installedCliCommand?: readonly string[],
): readonly string[] {
  const canonical = normalizeManagedAutomaticFix(automaticFix);
  const path = installedCliPath(installedCliCommand);
  return path === undefined
    ? canonical.command
    : Object.freeze(["node", path, ...canonical.command.slice(3)]);
}

export function fixCommandText(
  automaticFix: ManagedAutomaticFix,
  installedCliCommand?: readonly string[],
): string {
  const args = fixCommandArguments(automaticFix, installedCliCommand);
  return args[0] === "node"
    ? `(cd "$(git rev-parse --show-toplevel)" && node ${shellQuotePath(args[1]!, true)} ${args.slice(2).join(" ")})`
    : args.join(" ");
}
