import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Read one reviewed list, reject duplicates, and freeze every record. */
async function readReviewedRecords(root, source) {
  let metadata;
  try {
    metadata = JSON.parse(
      await readFile(join(root, "licenses", source.file), "utf8"),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw new Error(`unable to read ${source.plural}: ${error.message}`, {
      cause: error,
    });
  }
  const invalid = () => new Error(`invalid ${source.singular} metadata`);
  if (
    metadata?.schemaVersion !== 1 ||
    !Array.isArray(metadata[source.listField])
  )
    throw invalid();
  const seen = new Set();
  return metadata[source.listField].map((candidate) => {
    if (!source.isValid(candidate)) throw invalid();
    const key = source.identity(candidate);
    if (seen.has(key)) throw new Error(`duplicate ${source.singular}`);
    seen.add(key);
    return Object.freeze(source.select(candidate));
  });
}

export function obligationKey({ name, version, license }) {
  return `${name}\u0000${version}\u0000${license}`;
}

const OBLIGATION_FIELDS = [
  "name",
  "version",
  "license",
  "sourceUrl",
  "attribution",
  "changes",
  "notice",
];

export function readReviewedOverrides(root) {
  return readReviewedRecords(root, {
    file: "reviewed-overrides.json",
    listField: "overrides",
    singular: "reviewed license override",
    plural: "reviewed license overrides",
    isValid: (candidate) =>
      typeof candidate?.name === "string" &&
      typeof candidate.version === "string" &&
      typeof candidate.license === "string" &&
      typeof candidate.sourceUrl === "string" &&
      candidate.sourceUrl.startsWith("https://") &&
      typeof candidate.textFile === "string" &&
      candidate.textFile.startsWith("licenses/overrides/"),
    identity: ({ name, version }) => `${name}\u0000${version}`,
    select: ({ name, version, license, sourceUrl, textFile }) => ({
      name,
      version,
      license,
      sourceUrl,
      textFile,
    }),
  });
}

export function readReviewedObligations(root) {
  return readReviewedRecords(root, {
    file: "reviewed-obligations.json",
    listField: "obligations",
    singular: "reviewed obligation",
    plural: "reviewed obligations",
    isValid: (candidate) =>
      OBLIGATION_FIELDS.every(
        (field) =>
          typeof candidate?.[field] === "string" && candidate[field] !== "",
      ) && candidate.sourceUrl.startsWith("https://"),
    identity: obligationKey,
    select: (candidate) => ({ ...candidate }),
  });
}
