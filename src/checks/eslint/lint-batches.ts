import type { ESLint } from "eslint";
import type * as ts from "typescript";
import type { ManagedEslintOptions } from "./load-engine.js";
import type { groupFilesByRules } from "./managed-config.js";
import { MANAGED_TYPESCRIPT_PATH } from "../../core/project/source-paths.js";

export type LintEslintEngineFactory = (
  options: ManagedEslintOptions,
) => Pick<ESLint, "lintFiles">;

export interface PreparedLintSide {
  readonly canonicalRoot: string;
  readonly files?: Readonly<Record<string, string>>;
  readonly groups: ReturnType<typeof groupFilesByRules>;
  readonly typedProject?: { readonly programs: readonly ts.Program[] };
  readonly coveredTypeScript?: ReadonlySet<string>;
  readonly projectPaths?: readonly string[];
}

export type LintBatch = Readonly<{ files: readonly string[]; basic: boolean }>;

export function lintBatches(
  prepared: PreparedLintSide,
  files: readonly string[],
): readonly LintBatch[] {
  const covered = prepared.coveredTypeScript ?? new Set<string>();
  const typedFiles = files.filter(
    (path) => !MANAGED_TYPESCRIPT_PATH.test(path) || covered.has(path),
  );
  const basicFiles = files.filter(
    (path) => MANAGED_TYPESCRIPT_PATH.test(path) && !covered.has(path),
  );
  return Object.freeze([
    ...(typedFiles.length === 0
      ? []
      : [{ files: Object.freeze(typedFiles), basic: false }]),
    ...(basicFiles.length === 0
      ? []
      : [{ files: Object.freeze(basicFiles), basic: true }]),
  ]);
}

export function lintEngineOptions(
  prepared: PreparedLintSide,
  group: PreparedLintSide["groups"][number],
  batch: LintBatch,
): ManagedEslintOptions {
  return {
    cwd: prepared.canonicalRoot,
    mode: "lint",
    managedIgnores: [],
    ruleOverrides: group.rules,
    ...(batch.basic
      ? { typeInformation: "basic" as const }
      : prepared.typedProject === undefined
        ? {}
        : { typedProject: prepared.typedProject }),
  };
}
