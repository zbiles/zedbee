import { isInFolder } from "../../../shared/repository-path.js";
import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { join, posix, resolve } from "node:path";
import type { cruise } from "dependency-cruiser";
import { normalizedAliasSpecifier } from "../../../core/checks/compiler/aliases.js";
import type { PreparedSnapshotAliases } from "../../../core/checks/compiler/prepare-aliases.js";

/** Most specific workspace root first; the repository root "." last. */
function compareScopeRoots(left: string, right: string): number {
  return (
    Number(left === ".") - Number(right === ".") || right.length - left.length
  );
}

/** Finds the captured file an alias names, from the importing directory. */
function createAliasLookup(
  snapshotRoot: string,
  prepared: PreparedSnapshotAliases,
): (directory: string, request: string) => string | undefined {
  const scopes = [...prepared.workspaces.keys()].sort(compareScopeRoots);
  return (directory, request) => {
    const path = relativeRepositoryPath(snapshotRoot, resolve(directory));
    const scope = scopes.find((root) => isInFolder(root, path));
    if (scope === undefined) return undefined;
    const specifier = normalizedAliasSpecifier(request);
    return (
      prepared.paths.get(scope)?.[specifier]?.[0] ??
      prepared.workspaces
        .get(scope)
        ?.resolve(posix.join(path, ".zedbee-resolution.ts"), specifier)
    );
  };
}

/** Redirect only to pre-resolved captured files, scoped to the importing workspace. */
export function capturedAliasPlugin(
  snapshotRoot: string,
  prepared: PreparedSnapshotAliases,
): Extract<
  NonNullable<NonNullable<Parameters<typeof cruise>[2]>["plugins"]>[number],
  { apply: unknown }
> {
  const resolveAlias = createAliasLookup(snapshotRoot, prepared);
  return {
    apply(resolver) {
      const target = resolver.ensureHook("resolve");
      resolver
        .getHook("resolve")
        .tapAsync(
          { name: "ZedbeeSnapshotAliases", stage: -100 },
          (request, context, callback) => {
            if (request.request === undefined || request.path === false)
              return callback();
            const file = resolveAlias(request.path, request.request);
            if (file === undefined) return callback();
            return resolver.doResolve(
              target,
              { ...request, request: join(snapshotRoot, file) },
              "captured TypeScript alias",
              context,
              callback,
            );
          },
        );
    },
  };
}
