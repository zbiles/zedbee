import { isDeepStrictEqual } from "node:util";
import { parse } from "jsonc-parser";
import { parseConfigFile } from "../../../core/configuration/parse-config.js";
import { CONFIG_FILENAME } from "../../../core/configuration/selection-path.js";
import { resolveConfig } from "../../../core/configuration/profiles.js";
import {
  assertProjectEslintConfiguration,
  resolveWorkspaceLintPolicy,
} from "../../../core/configuration/project-eslint.js";
import type { RepositoryInspection } from "../../../core/project/types.js";
import { setJsoncValue } from "./jsonc-edit.js";
import type { CreateInitProposalOptions } from "../contract/types.js";

export class ProjectEslintSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectEslintSetupError";
  }
}

export const PROJECT_ESLINT_DISCLOSURE =
  "Project ESLint is experimental. It replaces managed lint, React, and static JSX accessibility checks with the project's rules. Coverage can be broader or narrower, and any repository change can require a full source scan.";

export const PROJECT_ESLINT_EXECUTION_DISCLOSURE =
  "The project's ESLint configuration and plugins execute code. Trust covers this repository's selected workspaces across branches and worktrees, including future edits and versions.";

export const PROJECT_ESLINT_MESSAGES_DISCLOSURE =
  "Full local diagnostic messages can quote source code and other private data, including in JSON reports. Declining keeps working analysis with redacted messages.";

type EslintOptions = Pick<
  CreateInitProposalOptions,
  "eslintEngine" | "projectEslintMessages"
>;

function usesProjectEngine(config: ReturnType<typeof parse>): boolean {
  return (
    config?.checks?.lint?.engine === "project" ||
    (config?.overrides ?? []).some(
      (entry: { checks?: { lint?: { engine?: string } } }) =>
        entry.checks?.lint?.engine === "project",
    )
  );
}

/**
 * Repeated setup must not erase existing explicit managed intent to make
 * a project selection appear valid. Conflicts stay visible in the diff.
 */
function restoreExplicitChecks(
  source: string,
  existing: ReturnType<typeof parse>,
): string {
  let after = source;
  for (const id of ["lint", "reactCorrectness", "reactAccessibility"]) {
    const generated = parse(after)?.checks?.[id];
    if (existing[id] !== undefined) {
      const lintDisabled =
        id === "lint" && (generated === "off" || generated?.severity === "off");
      const restored = lintDisabled
        ? {
            ...(typeof existing[id] === "string"
              ? { severity: existing[id] }
              : existing[id]),
            severity: "off",
          }
        : existing[id];
      if (!isDeepStrictEqual(generated, restored))
        after = setJsoncValue(after, ["checks", id], restored);
    } else if (id !== "lint" && generated !== undefined)
      after = setJsoncValue(after, ["checks", id], undefined);
  }
  return after;
}

function selectEngine(source: string, engine: "managed" | "project"): string {
  const lint = parse(source)?.checks?.lint;
  let after = setJsoncValue(source, ["checks", "lint"], {
    ...(typeof lint === "string" ? { severity: lint } : (lint ?? {})),
    engine,
  });
  if (engine !== "managed") return after;
  // Selecting managed globally also withdraws explicit workspace project
  // selections while preserving every scope's other policy and comments.
  const overrides = parse(after)?.overrides ?? [];
  for (const [index, override] of overrides.entries()) {
    if (override.checks?.lint?.engine !== undefined)
      after = setJsoncValue(
        after,
        ["overrides", index, "checks", "lint", "engine"],
        "managed",
      );
  }
  return after;
}

/** The engine, messages and workspaces a configuration resolves to. */
function effectiveEslintPolicy(
  source: string,
  inspection: RepositoryInspection,
  options: EslintOptions,
) {
  // A setting Zedbee does not know is not an ESLint conflict: stop there.
  const file = parseConfigFile(source, CONFIG_FILENAME);
  let engine: "managed" | "project" = options.eslintEngine ?? "managed";
  let messages: "redacted" | "full" =
    options.projectEslintMessages ?? "redacted";
  let roots: readonly string[] = [];
  const conflicts: string[] = [];
  try {
    const resolved = resolveConfig(file);
    engine = resolved.checks.lint.engine;
    messages = resolved.reporting.projectEslintMessages;
    roots = inspection.workspaces
      .filter(
        (workspace) =>
          resolveWorkspaceLintPolicy(resolved, workspace).engine === "project",
      )
      .map(({ relativeRoot }) => relativeRoot);
    if (roots.length > 0) engine = "project";
    assertProjectEslintConfiguration(resolved, inspection);
  } catch (error) {
    if (
      options.eslintEngine === "project" ||
      parse(source)?.checks?.lint?.engine === "project"
    )
      engine = "project";
    // An override can fail validation even when the global engine is managed.
    // Keep effective roots discovered above and prevent all proposal writes.
    conflicts.push(
      error instanceof Error ? error.message : "Invalid ESLint configuration.",
    );
  }
  return {
    engine,
    messages,
    roots: Object.freeze([...roots]),
    conflicts: Object.freeze(conflicts),
  };
}

export function configureInitEslint(
  source: string,
  before: string | null,
  inspection: RepositoryInspection,
  options: EslintOptions,
) {
  let after = source;
  const prior = before === null ? {} : parse(before);
  if (
    options.eslintEngine === "project" ||
    (options.eslintEngine === undefined && usesProjectEngine(prior))
  )
    after = restoreExplicitChecks(after, prior?.checks ?? {});
  if (options.eslintEngine !== undefined)
    after = selectEngine(after, options.eslintEngine);
  if (options.projectEslintMessages !== undefined)
    after = setJsoncValue(
      after,
      ["reporting", "projectEslintMessages"],
      options.projectEslintMessages,
    );
  return { after, ...effectiveEslintPolicy(after, inspection, options) };
}
