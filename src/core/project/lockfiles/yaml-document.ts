import { parseAllDocuments, type Document } from "yaml";
import { inventoryError } from "./errors.js";
import { validateParsedStructure } from "./validate-structure.js";

export type YamlLockfileDocument = Document.Parsed;

export function parseYamlLockfileDocument(
  contents: string,
  formatLabel: string,
): YamlLockfileDocument {
  const documents = parseAllDocuments(contents, {
    prettyErrors: false,
    strict: true,
    uniqueKeys: true,
  });
  // A project that pins pnpm gets a first document about pnpm itself. The
  // project's own packages are always in the last one.
  const document = documents.at(-1);
  if (
    document === undefined ||
    documents.some(({ errors }) => errors.length > 0) ||
    document.contents === null
  ) {
    throw inventoryError(
      "LOCKFILE_INVALID",
      `Zedbee could not parse the ${formatLabel} lockfile.`,
    );
  }
  return document;
}

export function readYamlLockfileData(
  document: YamlLockfileDocument,
  formatLabel: string,
): unknown {
  let rawData: unknown;
  try {
    rawData = document.toJS({ maxAliasCount: 0 });
  } catch {
    throw inventoryError(
      "LOCKFILE_INVALID",
      `Zedbee could not safely read the ${formatLabel} lockfile structure.`,
    );
  }
  validateParsedStructure(rawData, formatLabel);
  return rawData;
}
