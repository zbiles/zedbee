import { isAbsolute } from "node:path";
import type { Linter } from "eslint";
import { managedConfig } from "./checks/eslint/managed-config.js";
import { IGNORED_DIRECTORY_NAMES } from "./inspection/snapshot-registry.js";

export interface SwarmEslintOptions {
  /** Enable React correctness and accessibility using this installed React version. */
  readonly reactVersion?: string;
  /** Set false for non-DOM React projects such as Ink. Defaults to true when React is enabled. */
  readonly reactAccessibility?: boolean;
  /** Absolute directory used to locate TypeScript project configuration. */
  readonly tsconfigRootDir?: string;
  /** Use syntax-only TypeScript rules instead of type-aware rules. */
  readonly typeInformation?: "basic" | "typed";
}

/** Build managed flat config for ESLint operating on the working tree. */
export function createSwarmEslintConfig(
  options: SwarmEslintOptions = {},
): Linter.Config[] {
  const root = options.tsconfigRootDir ?? process.cwd();
  if (!isAbsolute(root))
    throw new TypeError("tsconfigRootDir must be an absolute path.");
  const ignores = IGNORED_DIRECTORY_NAMES.map((name) => `**/${name}/`);
  const config = [
    ...managedConfig({
      mode: "lint",
      managedIgnores: ignores,
      ...(options.typeInformation === "basic"
        ? { typeInformation: "basic" as const }
        : { projectServiceRoot: root }),
    }),
  ];
  if (options.reactVersion !== undefined) {
    config.push(
      ...managedConfig({
        mode: "react-correctness",
        managedIgnores: [],
        reactVersion: options.reactVersion,
        trackAnalyzerState: false,
      }),
    );
    if (options.reactAccessibility !== false) {
      config.push(
        ...managedConfig({ mode: "react-accessibility", managedIgnores: [] }),
      );
    }
  }
  return config;
}
