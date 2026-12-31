/** Managed JavaScript and TypeScript analyzers select lowercase source extensions. */
export const MANAGED_SOURCE_PATH = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/u;
export const MANAGED_TYPESCRIPT_PATH = /\.(?:ts|tsx|mts|cts)$/u;

/** JavaScript and TypeScript source whatever the case of its extension. */
export const SOURCE_PATH = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/iu;
export const SOURCE_GLOBS = ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"];

/**
 * A backslash is an ordinary character in macOS and Linux file names, but the
 * checks read it as a folder separator.
 */
export function hasUnsupportedName(path: string): boolean {
  return path.includes("\\");
}
