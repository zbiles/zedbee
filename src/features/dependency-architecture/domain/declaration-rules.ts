import type { IDependency } from "dependency-cruiser";
import { typesPackageName } from "../../../core/checks/project/package-name.js";
import { DEPENDENCY_RULE_NAMES, HOOK_INSTALLER_PATH } from "./rules.js";

const HOOK_INSTALLER = new RegExp(HOOK_INSTALLER_PATH);

/** Supplied by the program that runs the code, never by an installed package. */
const HOST_PACKAGES = new Set(["bun", "electron", "vscode"]);

export interface DependencyDeclarations {
  /** The workspace's own package name, which its files may import. */
  readonly ownName?: string | undefined;
  /** Tool configuration files, which are not production source. */
  readonly toolConfigs?: ReadonlySet<string>;
  readonly production: ReadonlySet<string>;
  readonly development: ReadonlySet<string>;
  readonly aliases?: readonly string[];
  readonly aliasConfigPath?: string;
  /** Whether an alias gives the import a path inside `node_modules`. */
  readonly isInstalledAlias?: (specifier: string) => boolean;
  readonly localAliasSpecifiers?: ReadonlySet<string>;
  readonly workspacePackages?: ReadonlySet<string>;
}

export function packageName(specifier: string): string | undefined {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#") ||
    specifier.startsWith("@/") ||
    specifier.startsWith("~/") ||
    /^[A-Za-z][A-Za-z+.-]*:/u.test(specifier)
  ) {
    return undefined;
  }
  const parts = specifier.split("/");
  const name = specifier.startsWith("@")
    ? parts.length >= 2
      ? `${parts[0]}/${parts[1]}`
      : undefined
    : parts[0];
  return name === undefined || name.length === 0 ? undefined : name;
}

export function matchesAlias(
  specifier: string,
  aliases: readonly string[],
): boolean {
  if (/^(?:\.{1,2}(?:[/\\]|$)|[/\\]|[A-Za-z][A-Za-z0-9+.-]*:)/u.test(specifier))
    return false;
  return aliases.some((alias) => {
    const star = alias.indexOf("*");
    return star === -1
      ? alias === specifier
      : specifier.length >= alias.length - 1 &&
          specifier.startsWith(alias.slice(0, star)) &&
          specifier.endsWith(alias.slice(star + 1));
  });
}

type ImportEdge = Pick<
  IDependency,
  "module" | "dependencyTypes" | "preCompilationOnly" | "couldNotResolve"
>;

/** Whether the manifest lists an installed package, rather than a workspace. */
export function declaresPackage(
  name: string,
  { production, development, workspacePackages }: DependencyDeclarations,
): boolean {
  return (
    (production.has(name) || development.has(name)) &&
    workspacePackages?.has(name) !== true
  );
}

/** An import that names a file or a built-in module, not a package. */
function isLocalImport(
  name: string,
  { module: specifier, dependencyTypes, couldNotResolve }: ImportEdge,
  declarations: DependencyDeclarations,
): boolean {
  // TypeScript looks for the package when an alias leads to no file.
  if (couldNotResolve && declaresPackage(name, declarations)) return false;
  const workspacePackage = declarations.workspacePackages?.has(name) === true;
  if (
    (!workspacePackage ||
      declarations.localAliasSpecifiers?.has(specifier) === true) &&
    matchesAlias(specifier, declarations.aliases ?? [])
  )
    return true;
  return (
    !workspacePackage &&
    dependencyTypes.some(
      (type) =>
        type === "core" ||
        type === "local" ||
        type === "localmodule" ||
        type.startsWith("aliased"),
    )
  );
}

/** The rule a package import breaks, if the manifest does not allow it. */
export function declarationRule(
  from: string,
  name: string,
  edge: ImportEdge,
  declarations: DependencyDeclarations,
): string | undefined {
  const { production, development, ownName } = declarations;
  if (
    name === ownName ||
    production.has(name) ||
    HOST_PACKAGES.has(name) ||
    isLocalImport(name, edge, declarations)
  )
    return undefined;
  // Building removes a types-only import, so any declaration will do.
  const typesOnly = edge.preCompilationOnly === true;
  if (typesOnly) {
    const types = typesPackageName(name);
    if (production.has(types) || development.has(types)) return undefined;
  }
  if (!development.has(name)) return DEPENDENCY_RULE_NAMES.missingDependency;
  return typesOnly || HOOK_INSTALLER.test(from)
    ? undefined
    : DEPENDENCY_RULE_NAMES.productionToDev;
}
