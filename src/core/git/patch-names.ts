import { invalidPatch } from "./invalid-patch.js";

// Read Git's original headers. parse-diff unquotes names and strips prefixes
// before exposing them, losing information needed to distinguish literal bytes.
function decodePatchName(raw: string): string {
  if (!raw.startsWith('"')) return raw;
  if (!raw.endsWith('"')) return invalidPatch();
  const chunks: Buffer[] = [];
  const escaped: Record<string, number> = {
    a: 7,
    b: 8,
    t: 9,
    n: 10,
    v: 11,
    f: 12,
    r: 13,
    '"': 34,
    "\\": 92,
  };
  for (const token of raw
    .slice(1, -1)
    .match(/[^\\]+|\\[0-3][0-7]{2}|\\[\s\S]|\\$/gu) ?? []) {
    if (!token.startsWith("\\")) chunks.push(Buffer.from(token));
    else {
      const code =
        token.length === 4
          ? Number.parseInt(token.slice(1), 8)
          : escaped[token.slice(1)];
      if (code === undefined) return invalidPatch();
      chunks.push(Buffer.from([code]));
    }
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    Buffer.concat(chunks),
  );
}

export function patchNames(
  header: string,
  renamedFrom?: string,
  renamedTo?: string,
): readonly [string, string] {
  if (renamedFrom !== undefined && renamedTo !== undefined)
    return [decodePatchName(renamedFrom), decodePatchName(renamedTo)];
  // Non-renames always repeat the same name. Their midpoint is unambiguous,
  // even when a legitimate name itself contains " b/".
  const middle = (header.length - 1) / 2;
  let fields =
    Number.isInteger(middle) && header[middle] === " "
      ? [header.slice(0, middle), header.slice(middle + 1)]
      : undefined;
  if (!fields || !/^"?a\//u.test(fields[0]!) || !/^"?b\//u.test(fields[1]!)) {
    fields = /^(.*) ("?b\/.*)$/u.exec(header)?.slice(1);
  }
  if (!fields) return invalidPatch();
  const [left, right] = fields.map(decodePatchName);
  if (!left?.startsWith("a/") || !right?.startsWith("b/"))
    return invalidPatch();
  return [left.slice(2), right.slice(2)];
}
