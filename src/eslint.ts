import { isAbsolute } from "node:path";
import type { Linter } from "eslint";
import { managedConfig } from "./features/managed-eslint/index.js";
import { IGNORED_DIRECTORY_NAMES } from "./core/project/ignored-directories.js";

export interface SwarmConfigOptions {
  /** Absolute project folder, used to find `tsconfig.json`; the current folder by default. */
  readonly root?: string;
  /** The installed React version. Turns on the React rules. */
  readonly react?: string;
  /** Set false for React without a browser DOM, such as Ink. */
  readonly accessibility?: boolean;
  /** Set false to lint TypeScript by syntax alone, without a `tsconfig.json`. */
  readonly typeAware?: boolean;
}

/** Swarm's managed rules as ESLint flat config. */
export function swarmConfig({
  root = process.cwd(),
  react,
  accessibility = true,
  typeAware = true,
}: SwarmConfigOptions = {}): Linter.Config[] {
  if (!isAbsolute(root)) throw new TypeError("root must be an absolute path.");
  const lint = managedConfig({
    mode: "lint",
    managedIgnores: IGNORED_DIRECTORY_NAMES.map((name) => `**/${name}/`),
    ...(typeAware
      ? { projectServiceRoot: root }
      : { typeInformation: "basic" as const }),
  });
  if (react === undefined) return [...lint];
  return [
    ...lint,
    ...managedConfig({
      mode: "react-correctness",
      managedIgnores: [],
      reactVersion: react,
      trackAnalyzerState: false,
    }),
    ...(accessibility
      ? managedConfig({ mode: "react-accessibility", managedIgnores: [] })
      : []),
  ];
}
