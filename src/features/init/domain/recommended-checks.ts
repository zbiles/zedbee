import { parse } from "jsonc-parser";
import { PROFILE_CHECKS } from "../../../core/catalog/check-definitions.js";
import {
  PROFILE_IDS,
  type ProfileId,
} from "../../../core/configuration/profile-ids.js";
import { CHECK_IDS } from "../../../core/catalog/check-ids.js";
import type { CheckId } from "../../../core/catalog/check-ids.js";
import type {
  Environment,
  RepositoryInspection,
} from "../../../core/project/types.js";
import type {
  CreateInitProposalOptions,
  InitOsvUnavailable,
} from "../contract/types.js";

const COMMON_CHECKS = new Set<CheckId>([
  "formatting",
  "lint",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "structuralSecurity",
  "secrets",
  "duplication",
  "deadCode",
]);

const ENVIRONMENT_ORDER: readonly Environment[] = [
  "javascript",
  "typescript",
  "react",
  "react-dom",
  "ink",
  "next",
  "remix",
  "vitest",
  "jest",
  "testing-library",
];

export function environments(
  inspection: RepositoryInspection,
): readonly Environment[] {
  const detected = new Set(
    inspection.workspaces.flatMap((workspace) => workspace.environments),
  );
  return Object.freeze(
    ENVIRONMENT_ORDER.filter((environment) => detected.has(environment)),
  );
}

export function recommendedChecks(
  inspection: RepositoryInspection,
  detected: readonly Environment[],
  profile: ProfileId,
): readonly CheckId[] {
  const checks = new Set(COMMON_CHECKS);
  if (detected.includes("typescript")) checks.add("types");
  if (
    detected.some((environment) =>
      ["react", "react-dom", "ink", "next", "remix"].includes(environment),
    )
  ) {
    checks.add("reactCorrectness");
  }
  if (
    detected.some((environment) =>
      ["react-dom", "next", "remix"].includes(environment),
    )
  ) {
    checks.add("reactAccessibility");
  }
  if (inspection.workspaces.length > 1) checks.add("dependencyArchitecture");
  if (inspection.lockfiles.length > 0) checks.add("vulnerabilities");
  const profileChecks = PROFILE_CHECKS[profile];
  return Object.freeze(
    CHECK_IDS.filter((check) => checks.has(check) && profileChecks.has(check)),
  );
}

export function effectiveInitProfile(
  before: string | null,
  selected?: ProfileId,
): ProfileId {
  const prior = before === null ? undefined : parse(before)?.profile;
  return (
    selected ??
    (PROFILE_IDS.includes(prior) ? (prior as ProfileId) : "recommended")
  );
}

/** Prior `.zedbeerc.jsonc` checks map, or `{}` when there is no config. */
export function existingCheckEntries(
  before: string | null,
): Record<string, unknown> {
  if (before === null) return {};
  const parsed: unknown = parse(before);
  const checks: unknown =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { checks?: unknown }).checks
      : undefined;
  if (typeof checks !== "object" || checks === null) return {};
  return checks as Record<string, unknown>;
}

/** The prior severity for a check, whether it was written as a string or object. */
function priorCheckSeverity(prior: unknown): unknown {
  if (typeof prior === "string") return prior;
  if (typeof prior === "object" && prior !== null) {
    return (prior as Record<string, unknown>).severity;
  }
  return undefined;
}

/** The prior `onUnavailable` mode for the vulnerabilities check. */
export function priorOnUnavailable(
  entries: Record<string, unknown>,
): InitOsvUnavailable | undefined {
  const prior: unknown = entries.vulnerabilities;
  if (typeof prior !== "object" || prior === null) return undefined;
  const onUnavailable: unknown = (prior as Record<string, unknown>)
    .onUnavailable;
  if (onUnavailable === "block" || onUnavailable === "warn")
    return onUnavailable;
  return undefined;
}

export function selectChecksForInit(
  options: CreateInitProposalOptions,
  existingChecks: Record<string, unknown>,
  recommended: readonly CheckId[],
): readonly CheckId[] {
  return Object.freeze(
    CHECK_IDS.filter((id) => {
      if (options.checks !== undefined) return options.checks.includes(id);
      const severity = priorCheckSeverity(existingChecks[id]);
      if (severity === "off") return false;
      return (
        severity === "warn" || severity === "error" || recommended.includes(id)
      );
    }),
  );
}
