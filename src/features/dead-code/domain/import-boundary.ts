import { leavesFolder } from "../../../shared/repository-path.js";
import { isBuiltin } from "node:module";
import { join, posix } from "node:path";
import { readJsonData } from "../../../core/files/read-json.js";
import { readContainedFile } from "../../../core/files/read-contained-file.js";
import type { SnapshotRegistry } from "../../../core/files/snapshot-registry.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { isRecord } from "../../../shared/is-record.js";
import {
  namesNoRepositoryFile,
  URL_SCHEME,
  WINDOWS_PATH,
} from "../../../core/checks/project/import-specifier.js";
import { requireContainedImport } from "../../../core/checks/project/require-contained-import.js";
import { sourceModuleSpecifiers } from "../../../core/checks/compiler/module-specifiers.js";
import type { CommentImports } from "../../../core/checks/compiler/module-specifiers.js";
import {
  conditionValues,
  selectMapping,
  substituteCapture,
  targetPath,
  validateTargetPath,
  type ImportMapping,
} from "./import-mapping.js";
import { rejectImport, validateSpecifier } from "./import-specifier-guard.js";
import type { KnipHelpers } from "./knip-helpers.js";
import {
  assertMissing,
  assertPackageMissing,
  cachedProbe,
  type MissingProbe,
} from "../data/missing-dependencies.js";

const NODE_CONDITIONS = new Set(["require", "import", "node", "default"]);
const BROWSER_CONDITIONS = new Set(["require", "import", "browser", "default"]);

/** The nearest package manifest, which owns a source file's `#` imports. */
interface PackageScope {
  readonly path: string;
  readonly imports?: Record<string, unknown>;
}

interface KnipImportValidatorOptions {
  readonly registry: SnapshotRegistry;
  readonly sanitizeSpecifier: KnipHelpers["sanitizeSpecifier"];
  readonly probeMissing?: MissingProbe | undefined;
  readonly resolveAlias?: (
    sourcePath: string,
    specifier: string,
  ) => string | undefined;
}

/** Proves that no import Knip will follow can leave the snapshot. */
export class KnipImportValidator {
  readonly #options: KnipImportValidatorOptions;
  readonly #registry: SnapshotRegistry;
  readonly #missing: MissingProbe;
  readonly #scopes = new Map<string, Promise<PackageScope | undefined>>();

  constructor(options: KnipImportValidatorOptions) {
    this.#options = options;
    this.#registry = options.registry;
    this.#missing = cachedProbe(options.probeMissing ?? assertMissing);
  }

  async validateImport(
    sourcePath: string,
    rawSpecifier: string,
  ): Promise<void> {
    if (namesNoRepositoryFile(rawSpecifier)) return;
    requireContainedImport(sourcePath, rawSpecifier);
    const specifier = this.#options.sanitizeSpecifier(rawSpecifier);
    requireContainedImport(sourcePath, specifier);
    if (this.#options.resolveAlias?.(sourcePath, specifier) !== undefined)
      return;
    if (!specifier.startsWith("#")) {
      if (!specifier.startsWith(".") && !isBuiltin(specifier))
        await this.#assertPackageMissing(sourcePath, specifier);
      return;
    }
    const scope = await this.#scopeFor(sourcePath);
    if (!scope?.imports) return;
    const mapping = selectMapping(scope.imports, specifier);
    if (!mapping) return;
    // Knip uses both condition sets. An existing local file does not prove its
    // primary resolver succeeds (for example, tsconfig resolution can fail first).
    // Validate the selected mapping in both, not every condition or unused alias.
    for (const conditions of [NODE_CONDITIONS, BROWSER_CONDITIONS])
      await this.#validateMapped(
        { scope, mapping, conditions },
        mapping.value,
        0,
      );
  }

  #assertPackageMissing(sourcePath: string, specifier: string): Promise<void> {
    return assertPackageMissing(
      this.#registry.snapshotRoot,
      sourcePath,
      specifier,
      this.#missing,
    );
  }

  #scopeFor(sourcePath: string): Promise<PackageScope | undefined> {
    const start = posix.dirname(sourcePath);
    let found = this.#scopes.get(start);
    if (!found) {
      found = this.#findScope(start);
      this.#scopes.set(start, found);
    }
    return found;
  }

  async #findScope(start: string): Promise<PackageScope | undefined> {
    let directory = start;
    while (true) {
      const path = posix.join(directory, "package.json");
      if (this.#registry.resolve(path) !== undefined) {
        const manifest = await readJsonData(this.#registry, path);
        if (!isRecord(manifest))
          throw new TypeError("Invalid package manifest");
        return {
          path,
          ...(isRecord(manifest.imports) ? { imports: manifest.imports } : {}),
        };
      }
      if (directory === ".") return undefined;
      directory = posix.dirname(directory);
    }
  }

  /** The first local target of a mapping value, validating each one tried. */
  async #validateMapped(
    selected: {
      readonly scope: PackageScope;
      readonly mapping: ImportMapping;
      readonly conditions: ReadonlySet<string>;
    },
    value: unknown,
    depth: number,
  ): Promise<string | undefined> {
    if (depth > LIMITS.deadCode.exportTargetDepth)
      throw new TypeError("Package import aliases are too deeply nested");
    if (typeof value === "string")
      return this.#validateTarget(selected.scope, selected.mapping, value);
    const items: readonly unknown[] = Array.isArray(value)
      ? value
      : conditionValues(value, selected.conditions);
    for (const item of items) {
      const target = await this.#validateMapped(selected, item, depth + 1);
      if (target !== undefined) return target;
    }
    return undefined;
  }

  async #validateTarget(
    scope: PackageScope,
    mapping: ImportMapping,
    value: string,
  ): Promise<string | undefined> {
    let target = targetPath(value);
    if (mapping.capture !== undefined)
      target = substituteCapture(mapping.key, target, mapping.capture);
    validateTargetPath(target);
    if (target.startsWith("./")) {
      const localPath = posix.join(posix.dirname(scope.path), target);
      await this.#validateLocalTarget(localPath);
      return localPath;
    }
    // An alias target is resolved as a package, even when named "fs" or "#x".
    // It is NOT a new source import to which builtin/# exclusions apply.
    await this.#assertPackageMissing(scope.path, target);
    return undefined; // Every install is absent: Oxc can try an array fallback.
  }

  async #validateLocalTarget(
    path: string,
    seen = new Set<string>(),
  ): Promise<void> {
    if (
      leavesFolder(path) ||
      path.split("/").some((part) => part.toLowerCase() === "node_modules")
    )
      rejectImport();
    if (seen.has(path)) return;
    if (seen.size > LIMITS.deadCode.exportTargetDepth)
      throw new TypeError("Package entrypoints are too deeply nested");
    seen.add(path);
    const entry = this.#registry.resolve(path);
    if (!entry) {
      // A missing target is an ordinary unresolved import, but an existing path
      // excluded from the inventory must not become a back door into analysis.
      await this.#missing(join(this.#registry.snapshotRoot, path));
      return;
    }
    if (entry.targetKind !== "directory") return;
    const main = await this.#directoryMain(path);
    if (main !== undefined)
      await this.#validateLocalTarget(
        posix.normalize(posix.join(path, main)),
        seen,
      );
  }

  /**
   * Pinned Oxc uses main for local directory resolution. Follow it only through
   * inventoried paths; ../ is valid here when it remains inside the snapshot.
   */
  async #directoryMain(path: string): Promise<string | undefined> {
    const manifestPath = posix.join(path, "package.json");
    if (!this.#registry.resolve(manifestPath)) return undefined;
    const manifest = await readJsonData(this.#registry, manifestPath);
    if (
      !isRecord(manifest) ||
      typeof manifest.main !== "string" ||
      !manifest.main
    )
      return undefined;
    const main = targetPath(manifest.main);
    validateSpecifier(manifestPath, main.startsWith(".") ? main : `./${main}`);
    if (
      posix.isAbsolute(main) ||
      WINDOWS_PATH.test(main) ||
      URL_SCHEME.test(main) ||
      /%(?:2e|2f|5c)/iu.test(main)
    )
      rejectImport();
    return main;
  }
}

export async function validateWorkspaceImports(
  registry: SnapshotRegistry,
  sourceFiles: readonly string[],
  collectCommentImports: CommentImports,
  validator: KnipImportValidator,
): Promise<void> {
  for (const sourcePath of sourceFiles) {
    const source = await readContainedFile(registry, sourcePath);
    for (const specifier of sourceModuleSpecifiers(
      sourcePath,
      source,
      collectCommentImports,
    )) {
      await validator.validateImport(sourcePath, specifier);
    }
  }
}
