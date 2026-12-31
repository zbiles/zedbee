import { ConfigError } from "../../../core/configuration/config-error.js";
import { RepositoryInspectionError } from "../../../core/files/inspection-error.js";
import {
  REPOSITORY_NOT_FOUND,
  RepositoryNotFoundError,
} from "../../../core/git/repository-root.js";
import { HookInstallationError } from "../../hooks/index.js";
import { InitRefusalError } from "../contract/refusal.js";

const FILE_PROBLEMS: Readonly<Record<string, string>> = {
  EACCES: "Permission was denied",
  EPERM: "The operation is not permitted",
  EROFS: "The disk is read-only",
  ENOSPC: "The disk is full",
};

function fileProblem(error: Error): string | undefined {
  const { code, path } = error as NodeJS.ErrnoException;
  const problem = code === undefined ? undefined : FILE_PROBLEMS[code];
  if (problem === undefined) return undefined;
  return path === undefined ? `${problem}.` : `${problem}: ${path}`;
}

/** What went wrong, for the failures whose wording is safe to show. */
export function knownFailureReason(error: unknown): string | undefined {
  if (error instanceof RepositoryNotFoundError)
    return REPOSITORY_NOT_FOUND.trimEnd();
  if (
    error instanceof InitRefusalError ||
    error instanceof HookInstallationError ||
    error instanceof ConfigError ||
    error instanceof RepositoryInspectionError
  )
    return error.message;
  return error instanceof Error ? fileProblem(error) : undefined;
}
