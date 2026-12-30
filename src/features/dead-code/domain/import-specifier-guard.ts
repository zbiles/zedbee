import { isContainedImportSpecifier } from "../../../core/checks/project/import-specifier.js";

export function rejectImport(): never {
  throw new TypeError("Dead-code import escaped the snapshot");
}

export function validateSpecifier(sourcePath: string, specifier: string): void {
  if (!isContainedImportSpecifier(sourcePath, specifier)) rejectImport();
}
