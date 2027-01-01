import { relativeRepositoryPath } from "../../../shared/repository-path.js";
import { dirname, join, relative, resolve } from "node:path";
import type * as ts from "typescript";
import type { DiagnosticMessagePolicy } from "../../configuration/resolved-config.js";
import { isContainedPath } from "../../../shared/repository-path.js";
import { CheckIncompleteError } from "../failures/incomplete-error.js";
import {
  installationReady,
  type InstallationScope,
} from "./installation-readiness.js";
import {
  packagesNamedBy,
  projectDiagnostics,
} from "./missing-package-diagnostic.js";
import { programRealPath } from "./host/compiler-host.js";
import { relatedWorkspaces } from "../project/related-workspaces.js";

interface RequiredInstallationOptions extends InstallationScope {
  readonly side: "baseline" | "target";
  readonly diagnosticMessages?: DiagnosticMessagePolicy;
}

/** Where package resolution starts for the file a diagnostic is about. */
function resolutionStart(
  diagnostic: ts.Diagnostic,
  { inspection, repositoryRoot, workspace }: InstallationScope,
): string {
  if (
    diagnostic.file !== undefined &&
    isContainedPath(inspection.snapshotRoot, diagnostic.file.fileName)
  )
    return dirname(
      resolve(
        repositoryRoot,
        relative(inspection.snapshotRoot, diagnostic.file.fileName),
      ),
    );
  return resolve(
    repositoryRoot,
    workspace.canonicalRelativeRoot ?? workspace.relativeRoot,
  );
}

/** Lookups made on the way up to the root, or undefined once one finds the
 * package, installed or linked to a folder of the repository. */
function failedLookups(
  name: string,
  start: string,
  { dependencies, programs, repositoryRoot }: InstallationScope,
): readonly string[] | undefined {
  const root = resolve(repositoryRoot);
  const searched: string[] = [];
  for (let path = start; ; path = dirname(path)) {
    const written = join(path, "node_modules", name);
    const folder = programs[0]
      ? programRealPath(programs[0], written)
      : written;
    if (dependencies.repositoryFolder(folder) !== undefined) return undefined;
    const manifestPath = join(folder, "package.json");
    searched.push(
      path === root
        ? `packages:${name}/package.json`
        : `repository:${relativeRepositoryPath(root, manifestPath)}`,
    );
    if (dependencies.fileExists(manifestPath)) return undefined;
    if (path === root || dirname(path) === path) return searched;
  }
}

/** True only when every lookup was captured and recorded as missing. */
function isProvenAbsent(
  name: string,
  start: string,
  scope: InstallationScope,
): boolean {
  const searched = failedLookups(name, start, scope);
  if (searched === undefined) return false;
  const relevant = scope.dependencies
    .manifest()
    ?.probes.filter((probe) => searched.includes(probe.path));
  if (
    relevant?.some(
      (probe) => probe.kind === "entry" && probe.entryType === "denied",
    )
  )
    throw new CheckIncompleteError({
      code: "COMPARISON_INPUTS_UNVERIFIED",
      message:
        "Required package resolution crossed an unsupported or unreadable installation boundary.",
      remediation:
        "Verify the workspace installation and supported package layout, then rerun.",
    });
  return (
    relevant !== undefined &&
    searched.every((path) =>
      relevant.some((probe) => probe.path === path && probe.kind === "missing"),
    )
  );
}

function findMissingPackage(
  declared: ReadonlySet<string>,
  scope: InstallationScope,
): string | undefined {
  for (const program of scope.programs)
    for (const diagnostic of projectDiagnostics(program)) {
      const candidates = packagesNamedBy(diagnostic, program).filter((name) =>
        declared.has(name),
      );
      if (candidates.length === 0) continue;
      const start = resolutionStart(diagnostic, scope);
      const missing = candidates.find((name) =>
        isProvenAbsent(name, start, scope),
      );
      if (missing !== undefined) return missing;
    }
  return undefined;
}

async function missingInstallationError(
  missing: string,
  options: RequiredInstallationOptions,
): Promise<CheckIncompleteError> {
  const { inspection, repositoryRoot, workspace } = options;
  const {
    reviewedInstallationLabels,
    INSTALLATION_MESSAGE,
    INSTALLATION_CONTEXTUAL_PREFIX,
    installationRemediation,
  } = await import("../results/installation-diagnostic.js");
  const labels =
    options.diagnosticMessages === "source-free"
      ? undefined
      : await reviewedInstallationLabels(
          inspection,
          workspace,
          missing,
          repositoryRoot,
        );
  return new CheckIncompleteError({
    code: "COMPARISON_INSTALLATION_UNAVAILABLE",
    message:
      labels === undefined
        ? INSTALLATION_MESSAGE
        : `${INSTALLATION_CONTEXTUAL_PREFIX}${labels.name}' for workspace '${labels.workspace}'.`,
    remediation:
      labels?.npmInstallRoot === undefined
        ? installationRemediation(repositoryRoot, workspace.relativeRoot)
        : `Run npm${labels.npmInstallRoot === "." ? "" : ` --prefix ${labels.npmInstallRoot}`} ci from the repository root, then rerun the scan.`,
    path: workspace.manifestPath,
    snapshot: options.side === "baseline" ? "last-commit" : "staged",
  });
}

/** An unresolved lookup alone does not prove a missing install. Require an
 * applicable declaration and captured absent package manifests. */
export async function assertRequiredInstallation(
  options: RequiredInstallationOptions,
): Promise<void> {
  const declared = new Set(
    relatedWorkspaces(options.inspection, options.workspace).flatMap(
      ({ dependencyDeclarations }) =>
        dependencyDeclarations.map(({ name }) => name),
    ),
  );
  if (installationReady(declared, options)) return;
  const missing = findMissingPackage(declared, options);
  if (missing !== undefined)
    throw await missingInstallationError(missing, options);
}
