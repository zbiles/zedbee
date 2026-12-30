import {
  applyEdits,
  findNodeAtLocation,
  type JSONPath,
  parse,
  parseTree,
} from "jsonc-parser";
import { isRecord } from "../shared/is-record.js";
import { CONFIG_VERSION } from "./schema.js";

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

/** `resources` only ever held `git`, so its contents take its place. */
function unwrapResources(source: string): string {
  const root = parseTree(source, [], { allowTrailingComma: true });
  const wrapper = root && findNodeAtLocation(root, ["resources"]);
  const git = root && findNodeAtLocation(root, ["resources", "git"]);
  if (wrapper === undefined || git === undefined) return source;
  return applyEdits(source, [
    {
      offset: wrapper.offset,
      length: wrapper.length,
      content: source.slice(git.offset, git.offset + git.length),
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
  return setVersion(renameKey(unwrapResources(renamed), ["resources"], "git"));
}
