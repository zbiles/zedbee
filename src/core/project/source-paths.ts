import { UNSAFE_PATH_CHARACTER } from "../../shared/repository-path.js";

/** Managed JavaScript and TypeScript analyzers select lowercase source extensions. */
export const MANAGED_SOURCE_PATH = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/u;
export const MANAGED_TYPESCRIPT_PATH = /\.(?:ts|tsx|mts|cts)$/u;

/** JavaScript and TypeScript source whatever the case of its extension. */
export const SOURCE_PATH = /\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/iu;
export const SOURCE_GLOBS = ["**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}"];

/**
 * macOS and Linux allow both in file names. The checks read a backslash as a
 * folder separator, and reports cannot hold an invisible character.
 */
export function hasUnsupportedName(path: string): boolean {
  return path.includes("\\") || UNSAFE_PATH_CHARACTER.test(path);
}
