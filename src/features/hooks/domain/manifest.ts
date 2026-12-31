import {
  applyEdits,
  findNodeAtLocation,
  parseTree,
  type Node,
} from "jsonc-parser";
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

/** The new entry's text, spaced the way the object around it already is. */
function insertedEntry(
  contents: string,
  parent: Node,
  depth: number,
  entry: Record<string, unknown>,
): string {
  const isEmpty = (parent.children ?? []).length === 0;
  const sibling = contents.slice(parent.offset, parent.offset + parent.length);
  const isInline = !(isEmpty ? contents : sibling).includes("\n");
  if (isInline) {
    const [key = "", value] = Object.entries(entry)[0] ?? [];
    const space = /":\s/u.test(sibling) ? " " : "";
    const text = `${JSON.stringify(key)}:${space}${JSON.stringify(value)}`;
    return isEmpty ? text : `,${space}${text}`;
  }
  const indent = /^[ \t]+(?=")/mu.exec(contents)?.[0] ?? "  ";
  const eol = contents.includes("\r\n") ? "\r\n" : "\n";
  const lines = JSON.stringify(entry, null, indent).split("\n").slice(1, -1);
  const text = lines
    .map((line) => `${eol}${indent.repeat(depth)}${line}`)
    .join("");
  return isEmpty ? `${text}${eol}${indent.repeat(depth)}` : `,${text}`;
}

/** Sets one text value in package.json, leaving the rest exactly as written. */
export function setManifestText(
  contents: string,
  [field, name]: readonly [field: string, name: string],
  value: string,
): string {
  const root = parseTree(contents);
  if (root === undefined) return contents;
  const current = findNodeAtLocation(root, [field, name]);
  if (current !== undefined)
    return applyEdits(contents, [
      {
        offset: current.offset,
        length: current.length,
        content: JSON.stringify(value),
      },
    ]);
  const existing = findNodeAtLocation(root, [field]);
  const parent = existing ?? root;
  const last = parent.children?.at(-1);
  return applyEdits(contents, [
    {
      offset:
        last === undefined ? parent.offset + 1 : last.offset + last.length,
      length: last === undefined ? parent.length - 2 : 0,
      content: insertedEntry(
        contents,
        parent,
        existing === undefined ? 0 : 1,
        existing === undefined
          ? { [field]: { [name]: value } }
          : { [name]: value },
      ),
    },
  ]);
}
