import { isRecord } from "../../../shared/is-record.js";
import { HookInstallationError } from "../contract/installation-error.js";

/** package.json as an object, or a refusal that names the file. */
export function parseManifest(contents: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(contents);
  } catch {
    parsed = undefined;
  }
  if (!isRecord(parsed))
    throw new HookInstallationError(
      "Zedbee could not read package.json as a JSON object. Fix the file, or save it without a byte order mark, then rerun zedbee init.",
    );
  return parsed;
}
