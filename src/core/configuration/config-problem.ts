import {
  findNodeAtLocation,
  type JSONPath,
  type Node,
  parseTree,
} from "jsonc-parser";
import type { z } from "zod";
import { displayRepositoryPath } from "../../shared/display-text.js";
import { CHECK_IDS, isCheckId } from "../catalog/check-ids.js";
import { configFileSchema } from "./schema.js";
import { compareCodeUnits } from "../../shared/compare.js";
import {
  isRepositoryOnlyKey,
  managedPolicyKeys,
  managedSettingKeys,
} from "./settings-registry.js";

type Issue = z.core.$ZodIssue;

/** A rejected setting, with its path from the top of the file. */
interface Problem {
  readonly path: JSONPath;
  readonly issue: Issue;
}

interface ConfigProblem {
  readonly path: string;
  readonly location: { readonly line: number; readonly column: number };
  readonly explanation: string;
}

function jsonPath(path: readonly PropertyKey[]): JSONPath {
  return path.map((part) => (typeof part === "number" ? part : String(part)));
}

/** The issue most likely to be the mistake: a misspelled name hides others. */
function firstCause(issues: readonly Issue[]): Issue | undefined {
  return issues.find(({ code }) => code === "unrecognized_keys") ?? issues[0];
}

function rejectsWholeValue({ code, path }: Issue): boolean {
  return path.length === 0 && code !== "unrecognized_keys";
}

const TYPE_NAMES: Readonly<Record<string, string>> = {
  array: "a list",
  boolean: "true or false",
  int: "a whole number",
  number: "a number",
  object: "an object",
  record: "an object",
  string: "text",
  tuple: "a list",
};

/** What the setting accepts, or nothing when only its own message can say. */
function acceptedForms(issue: Issue): readonly string[] {
  switch (issue.code) {
    case "invalid_value":
      return issue.values.map((value) =>
        typeof value === "string" ? JSON.stringify(value) : String(value),
      );
    case "invalid_type":
      return [TYPE_NAMES[issue.expected] ?? issue.expected];
    case "invalid_union":
      return issue.errors.flatMap((branch) => branch.flatMap(acceptedForms));
    case "too_small":
      return issue.origin === "number"
        ? [
            issue.inclusive === false
              ? `a number above ${issue.minimum}`
              : `a number of at least ${issue.minimum}`,
          ]
        : [];
    case "too_big":
      return issue.origin === "number" || issue.origin === "int"
        ? [`a number up to ${issue.maximum}`]
        : [];
    default:
      return [];
  }
}

/** Follows a setting with several accepted forms into the form that was meant. */
function findProblem(issue: Issue, parent: JSONPath = []): Problem {
  const path = [...parent, ...jsonPath(issue.path)];
  if (issue.code === "invalid_union") {
    const [meant] = issue.errors
      .filter((branch) => !branch.some(rejectsWholeValue))
      .sort((left, right) => left.length - right.length);
    const cause = meant && firstCause(meant);
    if (cause !== undefined) return findProblem(cause, path);
  }
  return { path, issue };
}

function isRepositoryOnly(path: JSONPath, key: string): boolean {
  const checkId = path.at(-1);
  return (
    path[0] === "overrides" &&
    typeof checkId === "string" &&
    isCheckId(checkId) &&
    isRepositoryOnlyKey(checkId, key)
  );
}

function knownNames(path: JSONPath): readonly string[] {
  if (path.length === 0)
    return Object.keys(configFileSchema.shape).filter(
      (key) => key !== "$schema",
    );
  const checks = path.lastIndexOf("checks");
  if (checks === -1) return [];
  const [checkId, section] = path.slice(checks + 1);
  if (checkId === undefined) return CHECK_IDS;
  if (typeof checkId !== "string" || !isCheckId(checkId)) return [];
  return section === "settings"
    ? [...managedSettingKeys(checkId)].sort(compareCodeUnits)
    : managedPolicyKeys(checkId).filter((key) => !isRepositoryOnly(path, key));
}

function listOf(names: readonly string[]): string {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} or ${names.at(-1)!}`;
}

function explain({ path, issue }: Problem, present: boolean): string {
  if (issue.code === "unrecognized_keys") {
    if (isRepositoryOnly(path, issue.keys[0]!))
      return "this setting applies to the whole repository, so it cannot be used in an override. Set it in the top-level checks.";
    const names = knownNames(path);
    return names.length === 0
      ? "unknown setting."
      : `unknown setting. Supported settings include ${names.join(", ")}.`;
  }
  const accepted = listOf([...new Set(acceptedForms(issue))]);
  if (!present) {
    return accepted === ""
      ? "this setting is required."
      : `this setting is required; expected ${accepted}.`;
  }
  return accepted === ""
    ? `${issue.message.replace(/\.$/u, "")}.`
    : `expected ${accepted}.`;
}

export function lineAndColumn(
  source: string,
  offset: number,
): { line: number; column: number } {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length, column: (lines.at(-1)?.length ?? 0) + 1 };
}

/** Where a setting starts, or the closest enclosing one when it is missing. */
function settingOffset(root: Node | undefined, path: JSONPath): number {
  for (let length = path.length; root && length > 0; length -= 1) {
    const node = findNodeAtLocation(root, path.slice(0, length));
    if (node !== undefined)
      return node.parent?.type === "property"
        ? node.parent.offset
        : node.offset;
  }
  return root?.offset ?? 0;
}

const MAXIMUM_NAME_LENGTH = 80;

/** Names come from the file, so they may hold anything a terminal would obey. */
function displayName(part: string | number): string {
  const name = String(part);
  return /^[\w@/.-]+$/u.test(name) && name.length <= MAXIMUM_NAME_LENGTH
    ? name
    : displayRepositoryPath(name.slice(0, MAXIMUM_NAME_LENGTH));
}

/** Explains one rejected setting without repeating the value that was written. */
export function describeConfigProblem(
  source: string,
  error: z.ZodError,
): ConfigProblem {
  const problem = findProblem(firstCause(error.issues)!);
  const { issue } = problem;
  const path =
    issue.code === "unrecognized_keys"
      ? [...problem.path, issue.keys[0]!]
      : problem.path;
  const root = parseTree(source, [], { allowTrailingComma: true });
  const present =
    root !== undefined && findNodeAtLocation(root, path) !== undefined;
  return {
    path: path.length === 0 ? "root" : path.map(displayName).join("."),
    location: lineAndColumn(source, settingOffset(root, path)),
    explanation: explain(problem, present),
  };
}
