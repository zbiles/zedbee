import { resolve } from "node:path";
import type { CapturedDependencies } from "./captured-dependencies.js";
import type { DiagnosticMessagePolicy } from "#src/core/configuration/resolved-config.js";
import type { ComparisonContext } from "#src/core/findings/comparison-context.js";
import { CheckIncompleteError } from "../failures/incomplete-error.js";
import { comparisonContext } from "../contract/comparison-context.js";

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

const UNVERIFIED_REMEDIATION =
  "Verify the workspace installation and supported layout. Include this diagnostic in a Swarm issue if normal project lookups cannot be verified.";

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

/** The package a lookup went through, if it is a folder of this repository. */
function linkedPackage(
  label: string,
  dependencies: CapturedDependencies,
): { readonly name: string; readonly folder: string } | undefined {
  const [, parents, name] =
    /^(.*?)node_modules\/((?:@[^/]+\/)?[^/]+)/u.exec(label) ?? [];
  if (name === undefined) return undefined;
  const folder = dependencies.repositoryFolder(
    resolve(
      dependencies.context.repositoryRoot,
      parents ?? "",
      "node_modules",
      name,
    ),
  );
  return folder === undefined ? undefined : { name, folder };
}

function unreadableError(
  identifier: string,
  dependencies: CapturedDependencies,
  diagnosticMessages: DiagnosticMessagePolicy | undefined,
): CheckIncompleteError {
  const separator = identifier.indexOf(":");
  const label = lookupLabel(
    identifier.slice(0, separator),
    identifier.slice(separator + 1),
    diagnosticMessages,
  );
  const linked =
    label === undefined ? undefined : linkedPackage(label, dependencies);
  if (linked !== undefined)
    return new CheckIncompleteError({
      code: "COMPARISON_INPUTS_UNVERIFIED",
      message: `Package '${linked.name}' could not be read. It is linked to '${linked.folder}', and the checked version of that folder does not have the files its imports need.`,
      remediation:
        "If the package's types come from a build, commit that output or point its types at source files, then rerun the scan.",
    });
  return new CheckIncompleteError({
    code: "COMPARISON_INPUTS_UNVERIFIED",
    message:
      label === undefined
        ? FAILURE_MESSAGES["unreadable-input"]
        : `A required dependency input could not be read safely: '${label}'.`,
    remediation: UNVERIFIED_REMEDIATION,
  });
}

function captureError(
  failure: CaptureFailure,
  dependencies: CapturedDependencies,
  diagnosticMessages: DiagnosticMessagePolicy | undefined,
): CheckIncompleteError {
  if (failure.reason === "capacity") return capacityError(failure);
  if (failure.reason === "invalid-manifest" && failure.lookup !== undefined)
    return lookupError(failure.lookup, diagnosticMessages);
  if (failure.reason === "unreadable-input" && failure.lookup !== undefined)
    return unreadableError(failure.lookup, dependencies, diagnosticMessages);
  const changed = failure.reason === "inputs-changed";
  return new CheckIncompleteError({
    code: changed
      ? "COMPARISON_INPUTS_CHANGED"
      : "COMPARISON_INPUTS_UNVERIFIED",
    message: FAILURE_MESSAGES[failure.reason],
    remediation: changed
      ? "Wait for dependency installation or updates to finish, then rerun the scan."
      : UNVERIFIED_REMEDIATION,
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
  if (failure !== undefined)
    throw captureError(failure, dependencies, diagnosticMessages);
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
