import { createHash } from "node:crypto";

/** The lowercase hexadecimal SHA-256 of some bytes, or of UTF-8 text. */
export function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

/** A whole string that is one such digest. */
export const SHA256_HEX = /^[a-f0-9]{64}$/u;
