import { CheckIncompleteError } from "../failures/incomplete-error.js";
import { isContainedImportSpecifier } from "./import-specifier.js";

/** Refuses an import that would lead a check to files outside the repository. */
export function requireContainedImport(
  sourcePath: string,
  specifier: string,
): void {
  if (isContainedImportSpecifier(sourcePath, specifier)) return;
  throw new CheckIncompleteError({
    code: "IMPORT_OUTSIDE_REPOSITORY",
    message:
      "This file has an import that leaves the repository, and Swarm only reads files inside it.",
    path: sourcePath,
    remediation:
      "Correct the import, or move the file it needs into the repository, then rerun the scan.",
  });
}
