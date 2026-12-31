import { realpath } from "node:fs/promises";

/** The path with every symbolic link resolved. Rejects when nothing is there. */
export function canonicalPath(path: string): Promise<string> {
  return realpath(path);
}
