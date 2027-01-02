import { extname } from "node:path";
import { visit } from "jsonc-parser";
import { prettierParserFor } from "./formatting-paths.js";

/** Whether the outermost object or list ends with a comma. */
function endsWithTrailingComma(source: string): boolean {
  let afterComma = false;
  let trailing = false;
  const other = () => {
    afterComma = false;
  };
  const close = () => {
    trailing = afterComma;
    afterComma = false;
  };
  visit(
    source,
    {
      onSeparator: (character) => {
        afterComma = character === ",";
      },
      onObjectBegin: other,
      onObjectProperty: other,
      onArrayBegin: other,
      onLiteralValue: other,
      onObjectEnd: close,
      onArrayEnd: close,
    },
    { allowTrailingComma: true },
  );
  return trailing;
}

/**
 * The parser for Zedbee's own Prettier. Both styles of .jsonc are common, so a
 * file that ends with a trailing comma keeps them and any other goes without.
 */
export function managedParserFor(
  file: string,
  source: string,
): ReturnType<typeof prettierParserFor> | "jsonc" {
  return extname(file).toLowerCase() === ".jsonc" &&
    endsWithTrailingComma(source)
    ? "jsonc"
    : prettierParserFor(file);
}
