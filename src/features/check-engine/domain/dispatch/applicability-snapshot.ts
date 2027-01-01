import {
  type CheckTarget,
  sanitizeCheckTarget,
} from "../../../../core/catalog/check-target.js";
import { compareCodeUnits } from "../../../../shared/compare.js";
import { displayProse } from "../../../../shared/display-text.js";
import { normalizeRepositoryRelativePath } from "../../../../shared/repository-path.js";
import type {
  CheckApplicability,
  ApplicableCheck,
} from "../../../../core/checks/contract/adapter.js";

type Untrusted = Record<string, unknown>;
type NetworkDisclosure = NonNullable<ApplicableCheck["networkDisclosure"]>;

type SharedScope = Pick<
  CheckApplicability,
  | "independentTargets"
  | "unchangedLintTargets"
  | "uncoveredPaths"
  | "unownedPaths"
  | "outputFolderPaths"
>;

function optionalList<K extends string, T>(
  candidate: Untrusted,
  field: K,
  invalid: string,
  sanitize: (items: readonly unknown[]) => readonly T[],
): { readonly [key in K]?: readonly T[] } {
  const value = candidate[field];
  if (value === undefined) return {};
  if (!Array.isArray(value)) throw new TypeError(invalid);
  return { [field]: Object.freeze(sanitize(value)) } as {
    [key in K]: readonly T[];
  };
}

const sortedPaths = (paths: readonly unknown[]): readonly string[] =>
  (paths as readonly string[])
    .map(normalizeRepositoryRelativePath)
    .sort(compareCodeUnits);

const checkTargets = (targets: readonly unknown[]): readonly CheckTarget[] =>
  (targets as readonly CheckTarget[]).map(sanitizeCheckTarget);

/** The paths and targets an adapter may report whether or not it applies. */
function snapshotScope(candidate: Untrusted): SharedScope {
  return {
    ...optionalList(
      candidate,
      "uncoveredPaths",
      "Adapter returned invalid uncovered paths",
      sortedPaths,
    ),
    ...optionalList(
      candidate,
      "unownedPaths",
      "Adapter returned invalid unowned paths",
      sortedPaths,
    ),
    ...optionalList(
      candidate,
      "outputFolderPaths",
      "Adapter returned invalid output folder paths",
      sortedPaths,
    ),
    ...optionalList(
      candidate,
      "independentTargets",
      "Adapter returned invalid independent targets",
      checkTargets,
    ),
    ...optionalList(
      candidate,
      "unchangedLintTargets",
      "Invalid unchanged lint targets",
      checkTargets,
    ),
  };
}

function snapshotSkipReason(reason: unknown): string {
  if (
    typeof reason !== "string" ||
    reason.length === 0 ||
    reason.trim() !== reason ||
    /[\u0000-\u001f\u007f]/u.test(reason)
  ) {
    throw new TypeError("Adapter returned an invalid skip reason");
  }
  return displayProse(reason, "skip reason");
}

function snapshotNetworkDisclosure(
  raw: unknown,
  executionClass: ApplicableCheck["executionClass"],
): NetworkDisclosure {
  if (executionClass !== "network" || typeof raw !== "object" || raw === null) {
    throw new TypeError("Adapter returned invalid network disclosure");
  }
  const disclosure = raw as Untrusted;
  if (
    !Array.isArray(disclosure.services) ||
    !Array.isArray(disclosure.metadata)
  ) {
    throw new TypeError("Adapter returned invalid network disclosure");
  }
  const services = Object.freeze(
    disclosure.services.map((service) =>
      displayProse(service, "network service"),
    ),
  );
  const metadata = Object.freeze(
    disclosure.metadata.map((field) => displayProse(field, "network metadata")),
  );
  if (services.length === 0 || metadata.length === 0) {
    throw new TypeError("Adapter returned invalid network disclosure");
  }
  return Object.freeze({ services, metadata });
}

function snapshotApplicable(
  candidate: Untrusted,
  scope: SharedScope,
): ApplicableCheck {
  const executionClass = candidate.executionClass;
  const requiresBaseline = candidate.requiresBaseline;
  const rawTargets = candidate.targets;
  const rawDisclosure = candidate.networkDisclosure;
  if (
    (executionClass !== "lightweight" &&
      executionClass !== "project-analysis" &&
      executionClass !== "network") ||
    typeof requiresBaseline !== "boolean" ||
    !Array.isArray(rawTargets)
  ) {
    throw new TypeError("Adapter returned invalid applicability");
  }
  const targets = Object.freeze(
    rawTargets
      .map((target) => sanitizeCheckTarget(target as CheckTarget))
      .sort((left, right) => compareCodeUnits(left.id, right.id)),
  );
  return Object.freeze({
    applies: true,
    executionClass,
    requiresBaseline,
    targets,
    ...scope,
    ...(rawDisclosure === undefined
      ? {}
      : {
          networkDisclosure: snapshotNetworkDisclosure(
            rawDisclosure,
            executionClass,
          ),
        }),
  });
}

/** Copies what an adapter said about its scope into an immutable, checked value. */
export function snapshotApplicability(value: unknown): CheckApplicability {
  if (typeof value !== "object" || value === null) {
    throw new TypeError("Adapter returned invalid applicability");
  }
  const candidate = value as Untrusted;
  const applies = candidate.applies;
  const scope = snapshotScope(candidate);
  if (applies === false)
    return Object.freeze({
      applies,
      reason: snapshotSkipReason(candidate.reason),
      ...scope,
    });
  if (applies !== true) {
    throw new TypeError("Adapter returned invalid applicability");
  }
  return snapshotApplicable(candidate, scope);
}
