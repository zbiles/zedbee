import { sha256Hex } from "../../../shared/sha256.js";

export function formattingFingerprint(
  file: string,
  startLine: number,
  endLine: number,
): string {
  return sha256Hex(
    ["formatting", "prettier", file, String(startLine), String(endLine)].join(
      "\0",
    ),
  );
}
