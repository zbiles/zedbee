import { LIMITS } from "../../settings/limits.js";
import {
  isContainedImportSpecifier,
  WINDOWS_PATH,
  URL_SCHEME,
} from "../project/import-specifier.js";
import { pinnedKnipModuleUrl } from "./managed-knip.js";
import {
  sourceModuleSpecifiers,
  type CommentImports,
} from "../typescript/aliases.js";
import { lstat } from "node:fs/promises";
import { isBuiltin } from "node:module";
import { isRecord } from "../../shared/is-record.js";
import { dirname, join, posix } from "node:path";
import { readContainedFile } from "../../project/read-contained-file.js";
import { readJsonData } from "../../project/read-json.js";
import type { SnapshotRegistry } from "../../project/snapshot-registry.js";

const NODE_CONDITIONS = new Set(["require", "import", "node", "default"]);
const BROWSER_CONDITIONS = new Set(["require", "import", "browser", "default"]);

function unsafeImport(): never {
  throw new TypeError("Dead-code import escaped the snapshot");
}

function validateSpecifier(sourcePath: string, specifier: string): void {
  if (!isContainedImportSpecifier(sourcePath, specifier)) unsafeImport();
}

async function assertMissing(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (
      ["ENOENT", "ENOTDIR"].includes(
        (error as NodeJS.ErrnoException).code ?? "",
      )
    )
      return;
    throw error;
  }
  throw new TypeError("Dead-code dependency resolution escaped the snapshot");
}

async function validatePackage(
  snapshotRoot: string,
  sourcePath: string,
  specifier: string,
  missing: (path: string) => Promise<void>,
): Promise<void> {
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : parts[0]!;
  let directory = dirname(join(snapshotRoot, sourcePath));
  while (true) {
    await missing(join(directory, "node_modules", ...name.split("/")));
    const parent = dirname(directory);
    if (parent === directory) return;
    directory = parent;
  }
}

interface Mapping {
  readonly key: string;
  readonly value: unknown;
  readonly capture?: string;
}

// Match the pinned resolver's exact-first / most-specific-pattern ordering.
// This only selects an imports mapping; Knip still performs actual resolution.
function selectMapping(
  imports: Record<string, unknown>,
  specifier: string,
): Mapping | undefined {
  if (!specifier.includes("*") && Object.hasOwn(imports, specifier)) {
    return { key: specifier, value: imports[specifier] };
  }
  let best: Mapping | undefined;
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
function targetPath(value: string): string {
  const delimiter = value.search(/[?]|(?<!^)#/u);
  return delimiter < 0 ? value : value.slice(0, delimiter);
}

function validateTargetPath(target: string): void {
  if (target.length === 0 || target.includes("\0")) unsafeImport();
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
    unsafeImport();
}

function substituteCapture(
  key: string,
  target: string,
  capture: string,
): string {
  return key.endsWith("/") && target.endsWith("/") && !target.includes("*")
    ? target + capture
    : target.replaceAll("*", () => capture);
}

/** Values of a conditions object whose condition is active, in key order. */
function conditionValues(
  value: unknown,
  conditions: ReadonlySet<string>,
): readonly unknown[] {
  if (!isRecord(value)) return [];
  return Object.entries(value)
    .filter(([condition]) => conditions.has(condition))
    .map(([, item]) => item);
}

interface Selection {
  readonly path: string;
  readonly imports?: Record<string, unknown>;
}

export async function createKnipImportValidator(
  registry: SnapshotRegistry,
  probeMissing: (path: string) => Promise<void> = assertMissing,
  resolveAlias?: (sourcePath: string, specifier: string) => string | undefined,
): Promise<{
  validateImport: (sourcePath: string, specifier: string) => Promise<void>;
  collectCommentImports: CommentImports;
}> {
  const probes = new Map<string, Promise<void>>();
  const missing = (path: string): Promise<void> => {
    let probe = probes.get(path);
    if (probe === undefined) {
      probe = probeMissing(path);
      probes.set(path, probe);
    }
    return probe;
  };
  // Reuse the pinned engine's spelling rules (loader prefixes, queries, fragments),
  // so validation sees the same source specifier as Knip. Never load project code.
  const module = (await import(pinnedKnipModuleUrl("util", "modules.js"))) as {
    sanitizeSpecifier?: unknown;
  };
  if (typeof module.sanitizeSpecifier !== "function")
    throw new TypeError("Invalid pinned Knip module helpers");
  const sanitizeSpecifier = module.sanitizeSpecifier as (
    value: string,
  ) => string;
  const commentsModule = (await import(
    pinnedKnipModuleUrl("typescript", "comments.js")
  )) as { extractImportsFromComments?: unknown };
  if (typeof commentsModule.extractImportsFromComments !== "function")
    throw new TypeError("Invalid pinned Knip comment helpers");
  const scopes = new Map<string, Promise<Selection | undefined>>();
  const scopeFor = (sourcePath: string): Promise<Selection | undefined> => {
    const start = posix.dirname(sourcePath);
    let found = scopes.get(start);
    if (!found) {
      found = (async () => {
        let directory = start;
        while (true) {
          const path = posix.join(directory, "package.json");
          if (registry.resolve(path) !== undefined) {
            const manifest = await readJsonData(registry, path);
            if (!isRecord(manifest))
              throw new TypeError("Invalid package manifest");
            return {
              path,
              ...(isRecord(manifest.imports)
                ? { imports: manifest.imports }
                : {}),
            };
          }
          if (directory === ".") return undefined;
          directory = posix.dirname(directory);
        }
      })();
      scopes.set(start, found);
    }
    return found;
  };

  const validateLocalTarget = async (
    path: string,
    seen = new Set<string>(),
  ): Promise<void> => {
    if (
      path === ".." ||
      path.startsWith("../") ||
      path.split("/").some((part) => part.toLowerCase() === "node_modules")
    )
      unsafeImport();
    if (seen.has(path)) return;
    if (seen.size > LIMITS.deadCode.exportTargetDepth)
      throw new TypeError("Package entrypoints are too deeply nested");
    seen.add(path);
    const entry = registry.resolve(path);
    if (!entry) {
      // A missing target is an ordinary unresolved import, but an existing path
      // excluded from the inventory must not become a back door into analysis.
      await missing(join(registry.snapshotRoot, path));
      return;
    }
    if (entry.targetKind !== "directory") return;
    const manifestPath = posix.join(path, "package.json");
    if (!registry.resolve(manifestPath)) return;
    const manifest = await readJsonData(registry, manifestPath);
    // Pinned Oxc uses main for local directory resolution. Follow it only through
    // inventoried paths; ../ is valid here when it remains inside the snapshot.
    if (
      isRecord(manifest) &&
      typeof manifest.main === "string" &&
      manifest.main
    ) {
      const main = targetPath(manifest.main);
      validateSpecifier(
        manifestPath,
        main.startsWith(".") ? main : `./${main}`,
      );
      if (
        posix.isAbsolute(main) ||
        WINDOWS_PATH.test(main) ||
        URL_SCHEME.test(main) ||
        /%(?:2e|2f|5c)/iu.test(main)
      )
        unsafeImport();
      await validateLocalTarget(posix.normalize(posix.join(path, main)), seen);
    }
  };

  const validateImport = async (
    sourcePath: string,
    rawSpecifier: string,
  ): Promise<void> => {
    validateSpecifier(sourcePath, rawSpecifier);
    const specifier = sanitizeSpecifier(rawSpecifier);
    validateSpecifier(sourcePath, specifier);
    if (resolveAlias?.(sourcePath, specifier) !== undefined) return;
    if (!specifier.startsWith("#")) {
      if (!specifier.startsWith(".") && !isBuiltin(specifier)) {
        await validatePackage(
          registry.snapshotRoot,
          sourcePath,
          specifier,
          missing,
        );
      }
      return;
    }
    const scope = await scopeFor(sourcePath);
    if (!scope?.imports) return;
    const mapping = selectMapping(scope.imports, specifier);
    if (!mapping) return;

    const visitTarget = async (value: string): Promise<string | undefined> => {
      let target = targetPath(value);
      if (mapping.capture !== undefined)
        target = substituteCapture(mapping.key, target, mapping.capture);
      validateTargetPath(target);
      if (target.startsWith("./")) {
        const localPath = posix.join(posix.dirname(scope.path), target);
        await validateLocalTarget(localPath);
        return localPath;
      }
      // An alias target is resolved as a package, even when named "fs" or "#x".
      // It is NOT a new source import to which builtin/# exclusions apply.
      await validatePackage(registry.snapshotRoot, scope.path, target, missing);
      return undefined; // Every install is absent: Oxc can try an array fallback.
    };
    const visit = async (
      value: unknown,
      conditions: ReadonlySet<string>,
      depth: number,
    ): Promise<string | undefined> => {
      if (depth > LIMITS.deadCode.exportTargetDepth)
        throw new TypeError("Package import aliases are too deeply nested");
      if (typeof value === "string") return visitTarget(value);
      const items: readonly unknown[] = Array.isArray(value)
        ? value
        : conditionValues(value, conditions);
      for (const item of items) {
        const target = await visit(item, conditions, depth + 1);
        if (target !== undefined) return target;
      }
      return undefined;
    };
    // Knip uses both condition sets. An existing local file does not prove its
    // primary resolver succeeds (for example, tsconfig resolution can fail first).
    // Validate the selected mapping in both, not every condition or unused alias.
    await visit(mapping.value, NODE_CONDITIONS, 0);
    await visit(mapping.value, BROWSER_CONDITIONS, 0);
  };
  return {
    validateImport,
    collectCommentImports:
      commentsModule.extractImportsFromComments as CommentImports,
  };
}

export async function validateWorkspaceImports(
  registry: SnapshotRegistry,
  sourceFiles: readonly string[],
  collectCommentImports: CommentImports,
  validateImport: (sourcePath: string, specifier: string) => Promise<void>,
): Promise<void> {
  for (const sourcePath of sourceFiles) {
    const source = await readContainedFile(registry, sourcePath);
    for (const specifier of sourceModuleSpecifiers(
      sourcePath,
      source,
      collectCommentImports,
    )) {
      await validateImport(sourcePath, specifier);
    }
  }
}
