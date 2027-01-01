import { basename, dirname, join } from "node:path";
import { isRecord } from "../../../shared/is-record.js";

export const NEXT_ENVIRONMENT = "next-env.d.ts";

const DECLARATIONS = `/// <reference types="next" />
/// <reference types="next/image-types/global" />
`;

function usesNext(manifest: string): boolean {
  let data: unknown;
  try {
    data = JSON.parse(manifest);
  } catch {
    return false;
  }
  return (
    isRecord(data) &&
    [data.dependencies, data.devDependencies].some(
      (section) => isRecord(section) && section.next !== undefined,
    )
  );
}

/**
 * Adds the `next-env.d.ts` of each Next.js project that has none. Next.js
 * writes the same file into every project and tells Git to ignore it, so a
 * commit lacks the types of imported images and styles.
 */
export function addNextEnvironments(files: Map<string, string>): void {
  for (const [path, text] of [...files]) {
    if (basename(path) !== "package.json" || !usesNext(text)) continue;
    const environment = join(dirname(path), NEXT_ENVIRONMENT);
    if (!files.has(environment)) files.set(environment, DECLARATIONS);
  }
}
