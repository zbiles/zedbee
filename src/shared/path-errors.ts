import type { Stats } from "node:fs";
import { lstat } from "node:fs/promises";

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;
}

/** The path itself does not exist. */
export function isFileNotFound(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

/** The path does not exist, or one of its parents is a file. */
export function isMissingPathError(error: unknown): boolean {
  return isFileNotFound(error) || errorCode(error) === "ENOTDIR";
}

/** The result of reading a path, or undefined when nothing is there. */
export async function ifPresent<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (isFileNotFound(error)) return undefined;
    throw error;
  }
}

/** What is at the path itself, without following a link; undefined if nothing. */
export function lstatIfPresent(path: string): Promise<Stats | undefined> {
  return ifPresent(lstat(path));
}
