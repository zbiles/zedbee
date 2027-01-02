import {
  applyEdits,
  modify,
  type JSONPath,
  type ModificationOptions,
} from "jsonc-parser";

/** Edit options used for every `.zedbeerc.jsonc` edit made by init. */
const EDIT_OPTIONS: ModificationOptions = {
  formattingOptions: { insertSpaces: true, tabSize: 2, eol: "\n" },
};

/** Sets one value, or removes it when `undefined`, keeping comments intact. */
export function setJsoncValue(
  source: string,
  path: JSONPath,
  value: unknown,
): string {
  return applyEdits(source, modify(source, path, value, EDIT_OPTIONS));
}
