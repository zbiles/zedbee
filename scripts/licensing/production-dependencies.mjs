import { compareText } from "../shared/compare-text.mjs";
import {
  validateDependencyMap,
  validateLockfile,
} from "./lockfile-validation.mjs";

function packageLabel(name, version) {
  return `${name ?? "unknown"}@${version ?? "unknown"}`;
}

function dependencyEntries(packageMetadata) {
  const required = Object.keys(packageMetadata.dependencies ?? {}).map(
    (name) => ({
      name,
      optional: false,
    }),
  );
  const peers = Object.keys(packageMetadata.peerDependencies ?? {})
    .filter(
      (name) => packageMetadata.peerDependenciesMeta?.[name]?.optional !== true,
    )
    .map((name) => ({ name, optional: false }));
  const optional = Object.keys(packageMetadata.optionalDependencies ?? {}).map(
    (name) => ({
      name,
      optional: true,
    }),
  );
  const entries = new Map();

  for (const dependency of required) entries.set(dependency.name, dependency);
  for (const dependency of peers) entries.set(dependency.name, dependency);
  for (const dependency of optional) entries.set(dependency.name, dependency);

  return [...entries.values()].sort((left, right) =>
    compareText(left.name, right.name),
  );
}

function hasPlatformConstraint(packageMetadata) {
  return (
    packageMetadata.os !== undefined ||
    packageMetadata.cpu !== undefined ||
    packageMetadata.libc !== undefined
  );
}

function followPackageLinks(packages, initialPackagePath) {
  let packagePath = initialPackagePath;
  const visited = new Set();

  while (packages[packagePath].link === true) {
    if (visited.has(packagePath)) {
      throw new Error(
        `package-lock.json contains a link cycle at ${packagePath}`,
      );
    }
    visited.add(packagePath);
    packagePath = packages[packagePath].resolved;
  }

  return { packagePath, packageMetadata: packages[packagePath] };
}

function resolveDependencyPackagePath(
  packages,
  parentPackagePath,
  dependencyName,
) {
  let searchPath = parentPackagePath;

  while (true) {
    const candidate = searchPath
      ? `${searchPath}/node_modules/${dependencyName}`
      : `node_modules/${dependencyName}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
    if (searchPath === "") return undefined;

    const nestedNodeModules = searchPath.lastIndexOf("/node_modules/");
    searchPath =
      nestedNodeModules === -1 ? "" : searchPath.slice(0, nestedNodeModules);
  }
}

/** Follow one queued edge to its package, or skip an absent optional one. */
function resolveQueuedDependency(packages, current) {
  const { parentPackagePath, dependency } = current;
  const linkedPath = resolveDependencyPackagePath(
    packages,
    parentPackagePath,
    dependency.name,
  );
  if (linkedPath === undefined) {
    if (current.optional) return undefined;
    throw new Error(
      `package-lock.json cannot resolve ${dependency.name} from ${
        parentPackagePath || "the root package"
      }`,
    );
  }
  const { packagePath, packageMetadata } = followPackageLinks(
    packages,
    linkedPath,
  );
  const name = packageMetadata.name ?? dependency.name;
  const optional = current.optional || packageMetadata.optional === true;
  const conditional =
    current.conditional || hasPlatformConstraint(packageMetadata);
  return {
    packagePath,
    packageMetadata,
    name,
    dependencyPath: [
      ...current.dependencyPath,
      packageLabel(name, packageMetadata.version),
    ],
    requirement: Number(conditional) * 2 + Number(optional),
    optional,
    conditional,
  };
}

function rootDependencyQueue(lockfile, vendoredDependencies) {
  const rootPackage = lockfile.packages[""];
  const rootLabel = packageLabel(
    rootPackage.name ?? lockfile.name,
    rootPackage.version ?? lockfile.version,
  );
  return dependencyEntries({
    ...rootPackage,
    dependencies: { ...rootPackage.dependencies, ...vendoredDependencies },
  }).map((dependency) => ({
    parentPackagePath: "",
    dependency,
    dependencyPath: [rootLabel],
    optional: dependency.optional,
    conditional: false,
  }));
}

/** Every locked package that ships, with the least demanding path to it. */
export function findProductionDependencies(
  lockfile,
  vendoredDependencies = {},
) {
  validateLockfile(lockfile);
  validateDependencyMap("", "vendoredDependencies", vendoredDependencies);
  const queue = rootDependencyQueue(lockfile, vendoredDependencies);
  const reachable = new Map();
  const visited = new Map();

  while (queue.length > 0) {
    const resolved = resolveQueuedDependency(lockfile.packages, queue.shift());
    if (resolved === undefined) continue;
    const { packageMetadata, ...entry } = resolved;
    // Four possible path requirements. Revisit descendants for each distinct
    // requirement because conditional and optional apply independently.
    const seen = visited.get(entry.packagePath) ?? new Set();
    if (seen.has(entry.requirement)) continue;
    seen.add(entry.requirement);
    visited.set(entry.packagePath, seen);
    const previous = reachable.get(entry.packagePath);
    if (!previous || entry.requirement < previous.requirement)
      reachable.set(entry.packagePath, entry);

    for (const dependency of dependencyEntries(packageMetadata)) {
      queue.push({
        parentPackagePath: entry.packagePath,
        dependency,
        dependencyPath: entry.dependencyPath,
        optional: entry.optional || dependency.optional,
        conditional: entry.conditional,
      });
    }
  }

  return [...reachable.values()]
    .map(({ requirement, ...entry }) => entry)
    .sort((left, right) => compareText(left.packagePath, right.packagePath));
}
