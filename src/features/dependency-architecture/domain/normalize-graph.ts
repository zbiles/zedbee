import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { canonicalText } from "../../../shared/canonical-text.js";
import { isAbsolute } from "node:path";
import type { ICruiseResult, IViolation } from "dependency-cruiser";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { CurrentPath } from "../../../core/findings/attribution/current-path.js";
import type { Observation } from "../../../core/findings/types.js";
import {
  DEPENDENCY_RULE_NAMES,
  HOOK_INSTALLER_PATH,
  TEST_PATH as TEST_PATH_PATTERN,
} from "./rules.js";

const HOOK_INSTALLER = new RegExp(HOOK_INSTALLER_PATH);
const RULES = new Set<string>(Object.values(DEPENDENCY_RULE_NAMES));
const TEST_PATH = new RegExp(TEST_PATH_PATTERN, "u");

export interface DependencyDeclarations {
  readonly production: ReadonlySet<string>;
  readonly development: ReadonlySet<string>;
  readonly aliases?: readonly string[];
  readonly aliasConfigPath?: string;
  readonly localAliasSpecifiers?: ReadonlySet<string>;
  readonly workspacePackages?: ReadonlySet<string>;
}

/** What one side's graph is read against. */
interface GraphScope {
  readonly snapshotRoot: string;
  readonly allowedSources: ReadonlySet<string>;
  readonly declarations: DependencyDeclarations;
  readonly currentPath?: CurrentPath | undefined;
}

function repositoryPath(path: string, snapshotRoot: string): string {
  const candidate = canonicalText(path, "dependency path");
  return normalizeRepositoryRelativePath(
    isAbsolute(candidate)
      ? relativeRepositoryPath(snapshotRoot, candidate)
      : candidate.replaceAll("\\", "/"),
  );
}

function rotations(nodes: readonly string[]): string[][] {
  return nodes.map((_, index) => [
    ...nodes.slice(index),
    ...nodes.slice(0, index),
  ]);
}

export function canonicalCycle(nodes: readonly string[]): readonly string[] {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new TypeError("Expected a dependency cycle");
  }
  const normalized = nodes.map((node) =>
    normalizeRepositoryRelativePath(node.replaceAll("\\", "/")),
  );
  const withoutClosingNode =
    normalized.length > 1 && normalized[0] === normalized.at(-1)
      ? normalized.slice(0, -1)
      : normalized;
  if (new Set(withoutClosingNode).size !== withoutClosingNode.length) {
    throw new TypeError("Expected unique dependency cycle nodes");
  }
  const candidates = [
    ...rotations(withoutClosingNode),
    ...rotations([...withoutClosingNode].reverse()),
  ];
  let best = candidates[0]!;
  let bestKey = JSON.stringify(best);
  for (const candidate of candidates.slice(1)) {
    const key = JSON.stringify(candidate);
    if (compareCodeUnits(key, bestKey) < 0) {
      best = candidate;
      bestKey = key;
    }
  }
  return Object.freeze(best);
}

function violationTarget(violation: IViolation, snapshotRoot: string): string {
  if (violation.unresolvedTo !== undefined) {
    return canonicalText(violation.unresolvedTo, "unresolved dependency");
  }
  const to = canonicalText(violation.to, "dependency target");
  if (isAbsolute(to) || to.startsWith(".") || to.includes("/")) {
    try {
      return repositoryPath(to, snapshotRoot);
    } catch {
      return sha256Hex(to);
    }
  }
  return to;
}

function message(rule: string): string {
  switch (rule) {
    case DEPENDENCY_RULE_NAMES.circular:
      return "Dependency cycle introduced or enlarged.";
    case DEPENDENCY_RULE_NAMES.unresolved:
      return "Import cannot be resolved.";
    case DEPENDENCY_RULE_NAMES.missingDependency:
      return "Imported package is not declared as a production dependency.";
    case DEPENDENCY_RULE_NAMES.productionToDev:
      return "Production source imports a development-only dependency.";
    case DEPENDENCY_RULE_NAMES.sourceToTest:
      return "Production source imports test-only code.";
    default:
      throw new TypeError("Unsupported dependency rule");
  }
}

function packageName(specifier: string): string | undefined {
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

/** One problem's identity, and the one that pairs it across renames. */
function identities(
  identity: (currentPath: CurrentPath) => string,
  currentPath: CurrentPath | undefined,
): Pick<Observation, "identity" | "comparisonIdentity"> {
  return {
    identity: identity((path) => path),
    ...(currentPath === undefined
      ? {}
      : { comparisonIdentity: identity(currentPath) }),
  };
}

function observation(
  { rule, from, to }: Readonly<Record<"rule" | "from" | "to", string>>,
  currentPath: CurrentPath | undefined,
  text: string = message(rule),
): Observation {
  return {
    check: "dependencyArchitecture",
    rule,
    ...identities(
      (current) => `edge:${rule}:${current(from)}->${current(to)}`,
      currentPath,
    ),
    severity: "error",
    message: text,
    location: { file: from },
  };
}

function matchesAlias(specifier: string, aliases: readonly string[]): boolean {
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

function isExemptDeclaration(
  specifier: string,
  dependencyName: string,
  dependencyTypes: readonly string[],
  declarations: DependencyDeclarations,
): boolean {
  const workspacePackage =
    declarations.workspacePackages?.has(dependencyName) === true;
  if (
    (!workspacePackage ||
      declarations.localAliasSpecifiers?.has(specifier) === true) &&
    matchesAlias(specifier, declarations.aliases ?? [])
  ) {
    return true;
  }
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

function declarationRule(
  from: string,
  dependencyName: string,
  declarations: DependencyDeclarations,
): string | undefined {
  const production = declarations.production.has(dependencyName);
  const development = declarations.development.has(dependencyName);
  if (development && !production) {
    return HOOK_INSTALLER.test(from)
      ? undefined
      : DEPENDENCY_RULE_NAMES.productionToDev;
  }
  return production || development
    ? undefined
    : DEPENDENCY_RULE_NAMES.missingDependency;
}

function declarationObservations(
  result: ICruiseResult,
  { snapshotRoot, allowedSources, declarations, currentPath }: GraphScope,
): readonly Observation[] {
  const observations: Observation[] = [];
  for (const module of result.modules) {
    const from = repositoryPath(module.source, snapshotRoot);
    if (!allowedSources.has(from) || TEST_PATH.test(from)) continue;
    for (const dependency of module.dependencies) {
      const specifier = canonicalText(
        dependency.module,
        "dependency specifier",
      );
      const dependencyName = packageName(specifier);
      if (dependencyName === undefined) continue;
      if (
        isExemptDeclaration(
          specifier,
          dependencyName,
          dependency.dependencyTypes,
          declarations,
        )
      ) {
        continue;
      }
      const rule = declarationRule(from, dependencyName, declarations);
      if (rule !== undefined) {
        observations.push(
          observation({ rule, from, to: dependencyName }, currentPath),
        );
      }
    }
  }
  return observations;
}

function cycleNodes(
  from: string,
  to: string,
  reportedCycle: readonly string[],
): readonly string[] {
  const nodes = [...new Set([from, to, ...reportedCycle])];
  return canonicalCycle(nodes);
}

function violationSource(
  rule: string,
  reportedFrom: string,
  reportedCycle: readonly string[],
  allowedSources: ReadonlySet<string>,
): string | undefined {
  if (allowedSources.has(reportedFrom)) return reportedFrom;
  if (rule !== DEPENDENCY_RULE_NAMES.circular) return undefined;
  return reportedCycle.find((path) => allowedSources.has(path));
}

function isIgnoredUnresolved(
  rule: string,
  violation: IViolation,
  declarations: DependencyDeclarations,
): boolean {
  if (rule !== DEPENDENCY_RULE_NAMES.unresolved) return false;
  const specifier = violation.unresolvedTo ?? violation.to;
  const name = packageName(specifier);
  return (
    name !== undefined &&
    declarations.workspacePackages?.has(name) !== true &&
    !matchesAlias(specifier, declarations.aliases ?? [])
  );
}

function unresolvedMessage(
  to: string,
  declarations: DependencyDeclarations,
): string {
  return `Import "${to}" cannot be resolved.${
    declarations.aliasConfigPath !== undefined &&
    matchesAlias(to, declarations.aliases ?? [])
      ? ` TypeScript configuration: ${declarations.aliasConfigPath}.`
      : ""
  }`;
}

function cycleObservations(
  rule: string,
  cycle: readonly string[],
  { allowedSources, currentPath }: GraphScope,
): readonly Observation[] {
  const paired = identities(
    (current) => `cycle:${canonicalCycle(cycle.map(current)).join(">")}`,
    currentPath,
  );
  return cycle
    .filter((path) => allowedSources.has(path))
    .map((path) => ({
      check: "dependencyArchitecture",
      rule,
      ...paired,
      severity: "error" as const,
      message: message(rule),
      location: { file: path },
    }));
}

function violationObservations(
  violation: IViolation,
  scope: GraphScope,
): readonly Observation[] {
  const { snapshotRoot, allowedSources, declarations, currentPath } = scope;
  const rule = canonicalText(violation.rule?.name, "dependency rule");
  if (!RULES.has(rule)) throw new TypeError("Unsupported dependency rule");
  const reportedFrom = repositoryPath(violation.from, snapshotRoot);
  const reportedCycle = (violation.cycle ?? []).map(({ name }) =>
    repositoryPath(name, snapshotRoot),
  );
  const from = violationSource(
    rule,
    reportedFrom,
    reportedCycle,
    allowedSources,
  );
  if (from === undefined) return [];
  const cycleIndex = reportedCycle.indexOf(from);
  const to =
    cycleIndex === -1
      ? violationTarget(violation, snapshotRoot)
      : reportedCycle[(cycleIndex + 1) % reportedCycle.length]!;
  if (isIgnoredUnresolved(rule, violation, declarations)) return [];
  if (rule === DEPENDENCY_RULE_NAMES.circular) {
    return cycleObservations(rule, cycleNodes(from, to, reportedCycle), scope);
  }
  return [
    observation(
      { rule, from, to },
      currentPath,
      rule === DEPENDENCY_RULE_NAMES.unresolved
        ? unresolvedMessage(to, declarations)
        : message(rule),
    ),
  ];
}

export function normalizeDependencyViolations(
  result: ICruiseResult,
  scope: GraphScope,
): readonly Observation[] {
  if (
    typeof result !== "object" ||
    result === null ||
    !Array.isArray(result.modules) ||
    typeof result.summary !== "object" ||
    result.summary === null ||
    !Array.isArray(result.summary.violations)
  ) {
    throw new TypeError("Expected dependency-cruiser result");
  }
  const observations = result.summary.violations.flatMap((violation) =>
    violationObservations(violation, scope),
  );
  const unique = new Map<string, Observation>();
  for (const observation of [
    ...observations,
    ...declarationObservations(result, scope),
  ]) {
    const key = `${observation.rule}:${observation.identity}:${observation.location?.file}`;
    unique.set(key, observation);
  }
  return Object.freeze(
    [...unique.values()].sort((left, right) =>
      compareCodeUnits(left.identity, right.identity),
    ),
  );
}
