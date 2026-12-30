import {
  type DiagnosticRedactionReason,
  isDiagnosticRedaction,
} from "../../core/findings/diagnostic-redaction.js";
import { LIMITS } from "../../shared/settings/limits.js";

export interface DiagnosticDetail {
  readonly findingId: string;
  readonly message: string;
  readonly redaction?: {
    readonly redacted: true;
    readonly reasons: readonly DiagnosticRedactionReason[];
  };
}

export const safeText = (s: string) =>
  s
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, LIMITS.diagnosticDetails.messageLength)
    .trimEnd();

export function sanitizeDiagnosticDetails(
  value: unknown,
): readonly DiagnosticDetail[] {
  if (!Array.isArray(value) || value.length > 256)
    throw new TypeError("Invalid diagnostic details");
  let bytes = 0;
  return value.map((v: Record<string, unknown>) => {
    if (
      !v ||
      typeof v.findingId !== "string" ||
      !/^[a-f0-9]{64}$/u.test(v.findingId) ||
      typeof v.message !== "string" ||
      v.message.length > LIMITS.diagnosticDetails.messageLength ||
      safeText(v.message) !== v.message
    )
      throw new TypeError("Invalid diagnostic detail");
    bytes += v.message.length * 2;
    if (bytes > LIMITS.diagnosticDetails.proseBytes)
      throw new TypeError("Diagnostic detail budget exceeded");
    let redaction: DiagnosticDetail["redaction"];
    const redactionValue: unknown = v.redaction;
    if (redactionValue !== undefined) {
      if (!isDiagnosticRedaction(redactionValue))
        throw new TypeError("Invalid diagnostic redaction");
      redaction = {
        redacted: true,
        reasons: [...redactionValue.reasons],
      };
    }
    return {
      findingId: v.findingId,
      message: v.message,
      ...(redaction ? { redaction } : {}),
    };
  });
}
