import { existsSync } from "node:fs";
import { join, posix } from "node:path";
import { defined } from "#src/shared/defined.js";
import { relatedWorkspaces } from "../project/related-workspaces.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "#src/core/project/types.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { reviewedNpmInstallRoot } from "./npm-install-root.js";

export const INSTALLATION_MESSAGE =
  "This checkout cannot resolve a package required by the workspace's declared dependencies.";

export const INSTALLATION_CONTEXTUAL_PREFIX = "This checkout cannot resolve '";

export const INSTALLATION_REMEDIATION =
  "Restore dependencies in this checkout using the repository's package-manager instructions, then rerun the scan.";

const PLUG_N_PLAY_REMEDIATION =
  "This project uses Yarn Plug'n'Play, which Zedbee cannot read: it needs packages in node_modules folders. Switch Yarn to them (nodeLinker: node-modules in .yarnrc.yml, or remove installConfig.pnp for Yarn 1) and run yarn install, or turn this check off.";

/** What to do about a missing package when npm cannot simply restore it. */
export function installationRemediation(
  repositoryRoot: string,
  workspaceRoot: string,
): string {
  for (let folder = workspaceRoot; ; folder = posix.dirname(folder)) {
    if (
      [".pnp.cjs", ".pnp.js"].some((name) =>
        existsSync(join(repositoryRoot, folder, name)),
      )
    )
      return PLUG_N_PLAY_REMEDIATION;
    if (folder === ".") return INSTALLATION_REMEDIATION;
  }
}

/** Only final local reports receive identifiers. Review immutable declaration
 * context and the proposed labels before crossing the analyzer result boundary.
 * All heavy imports remain lazy, and failure withholds details. */
export async function reviewedInstallationLabels(
  inspection: RepositoryInspection,
  workspace: WorkspaceInspection,
  name: string,
  repositoryRoot: string,
): Promise<
  | Readonly<{ name: string; workspace: string; npmInstallRoot?: string }>
  | undefined
> {
  if (
    name.length > 214 ||
    !/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/iu.test(name) ||
    workspace.relativeRoot.length > 512 ||
    !/^[a-z0-9._/-]+$/iu.test(workspace.relativeRoot)
  )
    return undefined;
  try {
    const related = relatedWorkspaces(inspection, workspace);
    const owners = related.filter((w) =>
      w.dependencyDeclarations.some((d) => d.name === name),
    );
    if (owners.length === 0 || related.length > 16) return undefined;
    const { capturedSourceRegistry } =
      await import("#src/core/files/source-capture.js");
    const { captureSnapshotRegistry } =
      await import("#src/core/files/capture-snapshot-registry.js");
    const { readContainedFile } =
      await import("#src/core/files/read-contained-file.js");
    const paths = owners.map((w) => w.manifestPath);
    const registry =
      capturedSourceRegistry(inspection.snapshotRoot, paths) ??
      (await captureSnapshotRegistry(inspection.snapshotRoot, paths));
    const { detectDiagnosticSecrets, diagnosticCredentialValues } =
      await import("./diagnostic-secret-review.js");
    const labels = `${name} ${workspace.relativeRoot}`;
    for (const path of paths) {
      const source = await readContainedFile(registry, path, {
        maxBytes: LIMITS.installedPackages.configBytes,
      });
      const messages = await detectDiagnosticSecrets(source, path);
      for (const range of messages) {
        if (!range) return undefined;
        const value = source.slice(range[0], range[1]);
        if (!value || labels.includes(value)) return undefined;
      }
      for (const value of diagnosticCredentialValues(source))
        if (labels.includes(value)) return undefined;
    }
    const direct = await detectDiagnosticSecrets(labels, "diagnostic.txt");
    if (direct.length !== 0) return undefined;
    const npmInstallRoot = await reviewedNpmInstallRoot({
      inspection,
      target: workspace.relativeRoot,
      related,
      owners,
      repositoryRoot,
    }).catch(() => undefined);
    return {
      name,
      workspace: workspace.relativeRoot,
      ...defined({ npmInstallRoot }),
    };
  } catch {
    return undefined;
  }
}
