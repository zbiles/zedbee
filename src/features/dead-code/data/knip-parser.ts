import type * as OxcParser from "oxc-parser";

const PLAIN_JAVASCRIPT = /\.[cm]?js$/iu;

/**
 * Oxc rejects JSX in `.js` files, where many React projects keep it, and then
 * loses the file's dynamic imports. Read those files again as JSX, and keep the
 * second reading only when it is clean.
 */
export function parserAcceptingJsx(parser: typeof OxcParser): typeof OxcParser {
  return {
    ...parser,
    parseSync(filename, sourceText, options) {
      const parsed = parser.parseSync(filename, sourceText, options);
      if (!PLAIN_JAVASCRIPT.test(filename) || parsed.errors.length === 0)
        return parsed;
      const withJsx = parser.parseSync(filename, sourceText, {
        ...options,
        lang: "jsx",
      });
      return withJsx.errors.length === 0 ? withJsx : parsed;
    },
  };
}
