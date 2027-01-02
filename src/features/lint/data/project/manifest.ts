import { isRecord } from "#src/shared/is-record.js";
import { readRegularFile } from "#src/shared/read-regular-file.js";
import { LIMITS } from "#src/shared/settings/limits.js";

export async function readBoundedJsonObject(
  path: string,
  maxBytes = LIMITS.files.manifestBytes,
): Promise<Record<string, unknown>> {
  const bytes = await readRegularFile(path, maxBytes);
  const value: unknown = JSON.parse(bytes.toString("utf8"));
  if (!isRecord(value)) throw new Error("Invalid manifest");
  return value;
}
