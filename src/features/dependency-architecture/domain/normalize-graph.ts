import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { sha256Hex } from "../../../shared/sha256.js";
import { canonicalText } from "../../../shared/canonical-text.js";
import { isAbsolute } from "node:path";
import type { ICruiseResult, IViolation } from "dependency-cruiser";
import { normalizeRepositoryRelativePath } from "../../../shared/repository-path.js";
import { compareCodeUnits } from "../../../shared/compare.js";
import type { NamedMessageListener } from "../../../core/checks/results/diagnostic-capture.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import type { CurrentPath } from "../../../core/findings/attribution/current-path.js";
import type { Observation } from "../../../core/findings/types.js";
import {
  declarationRule,
  declaresPackage,
  matchesAlias,
  packageName,
  type DependencyDeclarations,
} from "./declaration-rules.js";
import {
  DEPENDENCY_RULE_NAMES,
  TEST_PATH as TEST_PATH_PATTERN,
} from "./rules.js";

const RULES = new Set<string>(Object.values(DEPENDENCY_RULE_NAMES));
const TEST_PATH = new RegExp(TEST_PATH_PATTERN, "u");

/** What one side's graph is read against. */
interface GraphScope {
  readonly snapshotRoot: string;
  readonly allowedSources: ReadonlySet<string>;
  readonly declarations: DependencyDeclarations;
  readonly currentPath?: CurrentPath | undefined;
  readonly onNamed?: NamedMessageListener | undefined;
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

/** What each rule found, with a place for the name of what it is about. */
const MESSAGES: ReadonlyMap<string, (quotedName: string) => string> = new Map([
  [
    DEPENDENCY_RULE_NAMES.circular,
    (name) => `Dependency cycle${name} introduced or enlarged.`,
  ],
  [
    DEPENDENCY_RULE_NAMES.unresolved,
    (name) => `Import${name} cannot be resolved.`,
  ],
  [
    DEPENDENCY_RULE_NAMES.missingDependency,
    (name) =>
      `Imported package${name} is not declared as a production dependency.`,
  ],
  [
    DEPENDENCY_RULE_NAMES.productionToDev,
    (name) => `Production source imports a development-only dependency${name}.`,
  ],
  [
    DEPENDENCY_RULE_NAMES.sourceToTest,
    (name) => `Production source imports test-only code${name}.`,
  ],
]);

function message(rule: string, name?: string): string {
  const text = MESSAGES.get(rule);
  if (text === undefined) throw new TypeError("Unsupported dependency rule");
  return text(name === undefined ? "" : ` '${name}'`);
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
  { currentPath, onNamed }: GraphScope,
  hint = "",
): Observation {
  const found: Observation = {
    check: "dependencyArchitecture",
    rule,
    ...identities(
      (current) => `edge:${rule}:${current(from)}->${current(to)}`,
      currentPath,
    ),
    severity: "error",
    message: `${message(rule)}${hint}`,
    location: { file: from },
  };
  onNamed?.(found, `${message(rule, to)}${hint}`);
  return found;
}

function declarationObservations(
  result: ICruiseResult,
  scope: GraphScope,
): readonly Observation[] {
  const { snapshotRoot, allowedSources, declarations } = scope;
  const observations: Observation[] = [];
  for (const module of result.modules) {
    if (module.couldNotResolve === true) continue;
    const from = repositoryPath(module.source, snapshotRoot);
    if (
      !allowedSources.has(from) ||
      TEST_PATH.test(from) ||
      declarations.toolConfigs?.has(from) === true
    )
      continue;
    for (const dependency of module.dependencies) {
      const name = packageName(
        canonicalText(dependency.module, "dependency specifier"),
      );
      if (name === undefined) continue;
      const rule = declarationRule(from, name, dependency, declarations);
      if (rule !== undefined) {
        observations.push(observation({ rule, from, to: name }, scope));
      }
    }
  }
  return observations;
}

/** The files of a cycle, each importing the next, beginning with one of them. */
function startingAt(file: string, cycle: readonly string[]): readonly string[] {
  const start = cycle.indexOf(file);
  return [...cycle.slice(start), ...cycle.slice(0, start)];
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
  // Installed packages are not in the graph, whatever they are imported as.
  if (declarations.isInstalledAlias?.(specifier) === true) return true;
  const name = packageName(specifier);
  return (
    name !== undefined &&
    (declaresPackage(name, declarations) ||
      (declarations.workspacePackages?.has(name) !== true &&
        !matchesAlias(specifier, declarations.aliases ?? [])))
  );
}

/** Points at the file to fix when a TypeScript path alias is broken. */
function aliasHint(to: string, declarations: DependencyDeclarations): string {
  return declarations.aliasConfigPath !== undefined &&
    matchesAlias(to, declarations.aliases ?? [])
    ? ` TypeScript configuration: ${declarations.aliasConfigPath}.`
    : "";
}

/** Names a cycle's files in order, without listing a huge one in full. */
function cycleName(cycle: readonly string[]): string {
  const { cycleFiles } = LIMITS.diagnosticDetails;
  if (cycle.length <= cycleFiles) return [...cycle, cycle[0]].join(" > ");
  const hidden = cycle.length - cycleFiles;
  return `${cycle.slice(0, cycleFiles).join(" > ")} > ${hidden} more`;
}

function cycleObservations(
  rule: string,
  cycle: readonly string[],
  { allowedSources, currentPath, onNamed }: GraphScope,
): readonly Observation[] {
  const paired = identities(
    (current) => `cycle:${canonicalCycle(cycle.map(current)).join(">")}`,
    currentPath,
  );
  return canonicalCycle(cycle)
    .filter((path) => allowedSources.has(path))
    .map((path) => {
      const found: Observation = {
        check: "dependencyArchitecture",
        rule,
        ...paired,
        severity: "error",
        message: message(rule),
        location: { file: path },
      };
      onNamed?.(found, message(rule, cycleName(startingAt(path, cycle))));
      return found;
    });
}

function violationObservations(
  violation: IViolation,
  scope: GraphScope,
): readonly Observation[] {
  const { snapshotRoot, allowedSources, declarations } = scope;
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
    return cycleObservations(
      rule,
      cycleIndex === -1
        ? [...new Set([from, to, ...reportedCycle])]
        : [...new Set(reportedCycle)],
      scope,
    );
  }
  return [
    observation(
      { rule, from, to },
      scope,
      rule === DEPENDENCY_RULE_NAMES.unresolved
        ? aliasHint(to, declarations)
        : "",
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
