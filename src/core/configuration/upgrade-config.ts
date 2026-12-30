import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  type JSONPath,
  parse,
  parseTree,
} from "jsonc-parser";
import { isRecord } from "../../shared/is-record.js";
import { CONFIG_VERSION } from "./config-version.js";

/** What version 1 called each setting, innermost names first. */
const RENAMED_SETTINGS: readonly (readonly [from: JSONPath, to: string])[] = [
  [["pathExclusions"], "exclusions"],
  [["reporting", "diagnosticMessages"], "messages"],
  [["reporting", "sourceExcerpts"], "source"],
  [["resources", "git", "softTimeout"], "warnAfter"],
  [["resources", "git", "hardTimeout"], "timeout"],
  [["resources", "git", "outputLimitBytes"], "maxOutputBytes"],
];

/** Whether parsed settings use the format from before the current version. */
export function isOutdatedConfig(value: unknown): boolean {
  return isRecord(value) && value.schemaVersion === 1;
}

function renameKey(source: string, path: JSONPath, name: string): string {
  const root = parseTree(source, [], { allowTrailingComma: true });
  const key = root && findNodeAtLocation(root, path)?.parent?.children?.[0];
  return key === undefined
    ? source
    : applyEdits(source, [
        { offset: key.offset, length: key.length, content: `"${name}"` },
      ]);
}

/** Offset of a comma after the value in `text`, ignoring comments. */
function trailingComma(text: string): number | undefined {
  const scanner = createScanner(text, true);
  scanner.scan();
  const offset = scanner.getTokenOffset();
  return text[offset] === "," ? offset : undefined;
}

/** `resources` only ever held `git`, so its contents and comments replace it. */
function unwrapResources(source: string): string {
  const root = parseTree(source, [], { allowTrailingComma: true });
  const wrapper = root && findNodeAtLocation(root, ["resources"]);
  const git = root && findNodeAtLocation(root, ["resources", "git"]);
  const property = wrapper?.parent;
  if (
    wrapper === undefined ||
    git === undefined ||
    property === undefined ||
    wrapper.children?.length !== 1
  )
    return source;
  const end = wrapper.offset + wrapper.length;
  const gitEnd = git.offset + git.length;
  const before = source
    .slice(wrapper.offset + 1, gitEnd)
    .trimStart()
    // The contents move out one level.
    .replaceAll("\n  ", "\n");
  let after = source.slice(gitEnd, end - 1);
  const comma = trailingComma(after);
  if (comma !== undefined)
    after = after.slice(0, comma) + after.slice(comma + 1);
  // A line comment must keep the line break that ends it.
  if (!after.includes("//")) after = after.trimEnd();
  return applyEdits(source, [
    {
      offset: property.offset,
      length: end - property.offset,
      content: before + after,
    },
  ]);
}

function setVersion(source: string): string {
  const root = parseTree(source, [], { allowTrailingComma: true });
  const version = root && findNodeAtLocation(root, ["schemaVersion"]);
  return version === undefined
    ? source
    : applyEdits(source, [
        {
          offset: version.offset,
          length: version.length,
          content: String(CONFIG_VERSION),
        },
      ]);
}

/** Rewrites version 1 settings in place, keeping comments and choices. */
export function upgradeConfigSource(source: string): string {
  if (!isOutdatedConfig(parse(source, [], { allowTrailingComma: true })))
    return source;
  const renamed = RENAMED_SETTINGS.reduce(
    (current, [from, to]) => renameKey(current, from, to),
    source,
  );
  return setVersion(unwrapResources(renamed));
}
