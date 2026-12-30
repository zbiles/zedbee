import type { SourceLocation } from "../../../core/findings/types.js";
import { normalizeSourceLocation } from "../../../core/findings/attribution/fingerprint.js";

export function structuralSecurityIdentity(
  rule: string,
  location: SourceLocation,
): string {
  const normalized = normalizeSourceLocation(location);
  return [
    rule,
    normalized.file,
    normalized.startLine,
    normalized.startColumn,
    normalized.endLine,
    normalized.endColumn,
  ].join(":");
}
