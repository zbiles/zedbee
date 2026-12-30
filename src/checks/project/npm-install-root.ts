import {
  LOCKFILE_MANAGERS,
  lockfileManager,
  PNPM_WORKSPACE_FILE,
} from "../../core/project/package-manager.js";
import type {
  RepositoryInspection,
  WorkspaceInspection,
} from "../../core/project/types.js";
import { posix } from "node:path";
import { LIMITS } from "../../shared/settings/limits.js";

type PackageManifest = ReturnType<
  typeof import("../../core/project/package-manifest.js").parsePackageManifest
>;

interface NpmInstallRequest {
  readonly inspection: RepositoryInspection;
  /** Root of the workspace that is missing a package. */
  readonly target: string;
  /** That workspace and the workspaces containing it. */
  readonly related: readonly WorkspaceInspection[];
  /** The related workspaces that declare the missing package. */
  readonly owners: readonly WorkspaceInspection[];
  readonly repositoryRoot: string;
}

/** One folder an install command could run in, as the snapshot describes it. */
interface InstallCandidate {
  readonly root: string;
  readonly manifest: PackageManifest;
  readonly locks: readonly string[];
}

/** Reads each related manifest, or undefined when pnpm owns the installation. */
async function readInstallCandidates(
  inspection: RepositoryInspection,
  related: readonly WorkspaceInspection[],
): Promise<readonly InstallCandidate[] | undefined> {
  const { capturedSourceRegistry } =
    await import("../../core/project/source-capture.js");
  const { captureSnapshotRegistry } =
    await import("../../core/project/capture-snapshot-registry.js");
  const { readContainedFile } =
    await import("../../core/project/read-contained-file.js");
  const { parsePackageManifest } =
    await import("../../core/project/package-manifest.js");
  const pnpmControls = related.map(({ relativeRoot }) =>
    posix.join(relativeRoot, PNPM_WORKSPACE_FILE),
  );
  const paths = [
    ...related.map(({ manifestPath }) => manifestPath),
    ...pnpmControls,
  ];
  const registry =
    capturedSourceRegistry(inspection.snapshotRoot, paths) ??
    (await captureSnapshotRegistry(inspection.snapshotRoot, paths));
  // A pnpm workspace needs its own installation instructions, including in
  // checkouts with leftover npm lockfiles.
  if (pnpmControls.some((path) => registry.resolve(path) !== undefined))
    return undefined;
  return Promise.all(
    related.map(async (workspace) => ({
      root: workspace.relativeRoot,
      manifest: parsePackageManifest(
        JSON.parse(
          await readContainedFile(registry, workspace.manifestPath, {
            maxBytes: LIMITS.installedPackages.configBytes,
          }),
        ),
        workspace.manifestPath,
      ),
      locks: inspection.lockfiles.filter(
        (path) => posix.dirname(path) === workspace.relativeRoot,
      ),
    })),
  );
}

/** The npm workspace root covering the target, else the package's only owner. */
async function selectInstall(
  installs: readonly InstallCandidate[],
  { owners, target }: NpmInstallRequest,
): Promise<InstallCandidate | undefined> {
  const { matchesWorkspacePattern } =
    await import("../../core/project/workspace-patterns.js");
  const shared = installs.filter(
    ({ root, manifest }) =>
      root !== target &&
      matchesWorkspacePattern(
        posix.relative(root, target),
        manifest.workspacePatterns,
      ),
  );
  if (shared.length > 1) return undefined;
  return (
    shared[0] ??
    (owners.length === 1
      ? installs.find(({ root }) => root === owners[0]!.relativeRoot)
      : undefined)
  );
}

function usesAnotherManager({ manifest }: InstallCandidate): boolean {
  return (
    manifest.packageManager !== undefined &&
    !/^npm@\d+\.\d+\.\d+(?:[-+][0-9a-z.+-]+)?$/iu.test(manifest.packageManager)
  );
}

/** True when one npm lockfile, and no nested one, governs the installation. */
function isSoleNpmInstall(
  selected: InstallCandidate,
  installs: readonly InstallCandidate[],
): boolean {
  if (
    selected.locks.length !== 1 ||
    lockfileManager(posix.basename(selected.locks[0]!)) !== "npm"
  )
    return false;
  const covered = installs.filter(
    ({ root }) =>
      root === selected.root ||
      root.startsWith(`${selected.root}/`) ||
      selected.root === ".",
  );
  return !covered.some(
    (install) =>
      (install.root !== selected.root && install.locks.length > 0) ||
      usesAnotherManager(install),
  );
}

/** The folder where `npm ci` restores the package, when that is certain. */
export async function reviewedNpmInstallRoot(
  request: NpmInstallRequest,
): Promise<string | undefined> {
  const { inspection, related, repositoryRoot, target } = request;
  const installs = await readInstallCandidates(inspection, related);
  if (installs === undefined) return undefined;
  const selected = await selectInstall(installs, request);
  if (
    selected === undefined ||
    !isSoleNpmInstall(selected, installs) ||
    (selected.root !== "." &&
      !/^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/iu.test(
        selected.root,
      ))
  )
    return undefined;
  return (await liveInstallMetadataMatches(
    inspection.snapshotRoot,
    repositoryRoot,
    target,
    selected.locks[0]!,
  ))
    ? selected.root
    : undefined;
}

/** An install command acts on the working checkout, even for baseline errors. */
async function liveInstallMetadataMatches(
  snapshotRoot: string,
  repositoryRoot: string,
  target: string,
  selectedLock: string,
): Promise<boolean> {
  const { captureSnapshotRegistry } =
    await import("../../core/project/capture-snapshot-registry.js");
  const { canonicalizeSnapshotRoot } =
    await import("../../core/project/snapshot-root.js");
  const { readContainedFile } =
    await import("../../core/project/read-contained-file.js");
  const controls = new Map<string, number>();
  for (let root = target; ; root = posix.dirname(root)) {
    for (const name of ["package.json", ".npmrc", PNPM_WORKSPACE_FILE])
      controls.set(
        posix.join(root, name),
        LIMITS.installedPackages.configBytes,
      );
    for (const name of Object.keys(LOCKFILE_MANAGERS))
      controls.set(posix.join(root, name), 0);
    if (root === ".") break;
    if (controls.size > 144) return false;
  }
  controls.set(selectedLock, LIMITS.lockfiles.bytes);
  const paths = [...controls.keys()];
  const [snapshot, live] = await Promise.all([
    captureSnapshotRegistry(snapshotRoot, paths),
    canonicalizeSnapshotRoot(repositoryRoot).then((root) =>
      captureSnapshotRegistry(root, paths),
    ),
  ]);
  if (snapshot.exact(selectedLock)?.kind !== "file") return false;
  for (const [path, maxBytes] of controls) {
    const before = snapshot.resolve(path);
    const current = live.resolve(path);
    if (
      snapshot.unavailableSymlinks?.has(path) === true ||
      live.unavailableSymlinks?.has(path) === true ||
      before?.kind !== current?.kind ||
      (before !== undefined && before.kind !== "file")
    )
      return false;
    if (before === undefined || maxBytes === 0) continue;
    const [expected, actual] = await Promise.all([
      readContainedFile(snapshot, path, { maxBytes }),
      readContainedFile(live, path, { maxBytes }),
    ]);
    if (expected !== actual) return false;
  }
  return true;
}
