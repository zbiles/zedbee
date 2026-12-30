import { isRecord } from "../../../shared/is-record.js";
import { rejectImport, validateSpecifier } from "./import-specifier-guard.js";

export interface ImportMapping {
  readonly key: string;
  readonly value: unknown;
  readonly capture?: string;
}

// Match the pinned resolver's exact-first / most-specific-pattern ordering.
// This only selects an imports mapping; Knip still performs actual resolution.
export function selectMapping(
  imports: Record<string, unknown>,
  specifier: string,
): ImportMapping | undefined {
  if (!specifier.includes("*") && Object.hasOwn(imports, specifier)) {
    return { key: specifier, value: imports[specifier] };
  }
  let best: ImportMapping | undefined;
  let bestPrefix = -1;
  for (const key of Object.keys(imports)) {
    if (!key.startsWith("#")) continue;
    const star = key.indexOf("*");
    const prefix = star < 0 ? key : key.slice(0, star);
    const suffix = star < 0 ? "" : key.slice(star + 1);
    if (star < 0 && !key.endsWith("/")) continue;
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    if (
      specifier.length < key.length ||
      (star < 0 && specifier.length === key.length)
    )
      continue;
    const prefixLength = star < 0 ? key.length : star + 1;
    if (
      prefixLength < bestPrefix ||
      (prefixLength === bestPrefix && best && key.length <= best.key.length)
    )
      continue;
    best = {
      key,
      value: imports[key],
      capture: specifier.slice(
        prefix.length,
        suffix.length ? -suffix.length : undefined,
      ),
    };
    bestPrefix = prefixLength;
  }
  return best;
}

// Oxc parses target query/fragment components before replacing wildcard captures.
export function targetPath(value: string): string {
  const delimiter = value.search(/[?]|(?<!^)#/u);
  return delimiter < 0 ? value : value.slice(0, delimiter);
}

export function validateTargetPath(target: string): void {
  if (target.length === 0 || target.includes("\0")) rejectImport();
  validateSpecifier("package.json", target);
  const path = target.startsWith("./") ? target.slice(2) : target;
  // Do not let native decoding or path normalization hide a traversal/ignored install.
  if (
    /%(?:2e|2f|5c)/iu.test(path) ||
    path
      .split("/")
      .some(
        (part) =>
          part === "." ||
          part === ".." ||
          part.toLowerCase() === "node_modules",
      )
  )
    rejectImport();
}

export function substituteCapture(
  key: string,
  target: string,
  capture: string,
): string {
  return key.endsWith("/") && target.endsWith("/") && !target.includes("*")
    ? target + capture
    : target.replaceAll("*", () => capture);
}

/** Values of a conditions object whose condition is active, in key order. */
export function conditionValues(
  value: unknown,
  conditions: ReadonlySet<string>,
): readonly unknown[] {
  if (!isRecord(value)) return [];
  return Object.entries(value)
    .filter(([condition]) => conditions.has(condition))
    .map(([, item]) => item);
}
