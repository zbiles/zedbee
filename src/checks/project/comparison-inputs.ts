import type { CapturedDependencies } from "../cache/captured-dependencies.js";
import type { DiagnosticMessagePolicy } from "../../core/configuration/resolved-config.js";
import type { ComparisonContext } from "../../core/findings/comparison-context.js";
import { CheckIncompleteError } from "../results/incomplete-error.js";
import { comparisonContext } from "./comparison-context.js";

type CaptureFailure = NonNullable<ReturnType<CapturedDependencies["failure"]>>;

type FailureOf<R extends CaptureFailure["reason"]> = Extract<
  CaptureFailure,
  { reason: R }
>;

const CAPACITY_LABELS: Readonly<
  Record<FailureOf<"capacity">["resource"], string>
> = {
  metadataBytes: "metadata bytes",
  probes: "dependency probes",
  bytes: "retained file bytes",
  fileBytes: "bytes per dependency file",
  names: "directory entry names",
};

const FAILURE_MESSAGES = {
  "unsupported-scope":
    "Analysis could not track a dependency lookup within the supported project and installation boundaries.",
  "inputs-changed": "Required dependency inputs changed during this scan.",
  "unreadable-input": "A required dependency input could not be read safely.",
  "invalid-manifest":
    "Dependency tracking produced invalid comparison records.",
} as const satisfies Readonly<
  Record<Exclude<CaptureFailure["reason"], "capacity">, string>
>;

function capacityError(failure: FailureOf<"capacity">): CheckIncompleteError {
  return new CheckIncompleteError({
    code: "COMPARISON_INPUTS_LIMIT_EXCEEDED",
    message: `Dependency tracking exceeded its ${CAPACITY_LABELS[failure.resource]} limit (observed ${failure.observed}; limit ${failure.limit}).`,
    remediation:
      "Share this capacity diagnostic with the Swarm maintainer so the supported project size can be reviewed.",
  });
}

/** A lookup's displayable path, or undefined when it may not be shown. */
function lookupLabel(
  scope: string,
  lookup: string,
  diagnosticMessages: DiagnosticMessagePolicy | undefined,
): string | undefined {
  if (
    diagnosticMessages === "source-free" ||
    !["baseline", "target", "repository", "packages"].includes(scope) ||
    lookup.length > 240 ||
    !lookup
      .split("/")
      .every(
        (part) =>
          /^[a-z0-9_@.-][a-z0-9_@.:-]*$/iu.test(part) &&
          part !== "." &&
          part !== "..",
      )
  )
    return undefined;
  return scope === "packages" ? `node_modules/${lookup}` : lookup;
}

function lookupError(
  identifier: string,
  diagnosticMessages: DiagnosticMessagePolicy | undefined,
): CheckIncompleteError {
  const separator = identifier.indexOf(":");
  const scope = identifier.slice(0, separator);
  const label = lookupLabel(
    scope,
    identifier.slice(separator + 1),
    diagnosticMessages,
  );
  return new CheckIncompleteError({
    code: "COMPARISON_INPUTS_UNVERIFIED",
    message:
      label === undefined
        ? "Dependency tracking could not validate a file lookup record."
        : `Dependency tracking could not validate the file lookup '${label}'.`,
    remediation:
      "Include this lookup diagnostic in a Swarm issue so the resolver can be reviewed.",
    ...(scope === "baseline"
      ? { snapshot: "last-commit" }
      : scope === "target"
        ? { snapshot: "staged" }
        : {}),
  });
}

function captureError(
  failure: CaptureFailure,
  diagnosticMessages: DiagnosticMessagePolicy | undefined,
): CheckIncompleteError {
  if (failure.reason === "capacity") return capacityError(failure);
  if (failure.reason === "invalid-manifest" && failure.lookup !== undefined)
    return lookupError(failure.lookup, diagnosticMessages);
  const changed = failure.reason === "inputs-changed";
  return new CheckIncompleteError({
    code: changed
      ? "COMPARISON_INPUTS_CHANGED"
      : "COMPARISON_INPUTS_UNVERIFIED",
    message: FAILURE_MESSAGES[failure.reason],
    remediation: changed
      ? "Wait for dependency installation or updates to finish, then rerun the scan."
      : "Verify the workspace installation and supported layout. Include this diagnostic in a Swarm issue if normal project lookups cannot be verified.",
  });
}

/** Confirms that everything the analysis read is known and still unchanged. */
export function verifyComparisonInputs(
  dependencies: CapturedDependencies,
  diagnosticMessages?: DiagnosticMessagePolicy,
): ComparisonContext {
  // Building the manifest can itself record a failure, so it comes first.
  const manifest = dependencies.manifest();
  const failure = dependencies.failure();
  if (failure !== undefined) throw captureError(failure, diagnosticMessages);
  if (manifest === undefined)
    return comparisonContext("unverified", "unsupported-inputs");
  if (!dependencies.validate(manifest))
    throw new CheckIncompleteError({
      code: "COMPARISON_INPUTS_CHANGED",
      message:
        "Analysis could not complete because required installation inputs changed during this scan.",
      remediation:
        "Wait for installation or dependency updates to finish and rerun.",
    });
  return comparisonContext();
}
