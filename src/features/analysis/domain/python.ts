import type { CheckAdapter } from "#src/core/checks/contract/adapter.js";
import {
  DEFAULT_CHECK_ADAPTERS,
  type PreparedCheckDispatch,
} from "#src/features/check-engine/index.js";
import {
  countUncheckedPythonFiles,
  PYTHON_TARGET_ID,
  createPythonAdapters,
  discoverPythonInstallation,
  pythonChangedPaths,
  createPythonAnalysis,
} from "#src/features/python/index.js";
import { CheckIncompleteError } from "#src/core/checks/failures/incomplete-error.js";
import type { SessionDispatchContext } from "./dispatch-context.js";
import type { SessionRun } from "./session-run.js";

type PythonInstallation = Awaited<
  ReturnType<typeof discoverPythonInstallation>
>;

/** Python adapters for this session, and the installation view behind them. */
interface PythonSession {
  readonly adapters: readonly CheckAdapter[];
  cleanup(): Promise<void>;
}

export function isPythonTarget({
  target,
}: PreparedCheckDispatch["scheduledTargets"][number]): boolean {
  return target.kind === "repository" && target.id === PYTHON_TARGET_ID;
}

function adaptersFor(
  installation: PythonInstallation,
): readonly CheckAdapter[] {
  if (installation.status === "available")
    return createPythonAdapters(createPythonAnalysis(installation));
  if (installation.status === "broken")
    return createPythonAdapters(async () => {
      throw new CheckIncompleteError({
        code: "PYTHON_INSTALLATION_INCOMPLETE",
        message: "The Python runtime installation is incomplete.",
        remediation: installation.reason,
      });
    });
  return [];
}

export async function openPythonSession(
  run: SessionRun,
  dispatchContext: SessionDispatchContext,
): Promise<PythonSession> {
  const { options, dependencies, state } = run;
  const paths = pythonChangedPaths(dispatchContext.changeSet, "target");
  const eligible =
    dependencies.adapters === DEFAULT_CHECK_ADAPTERS &&
    dependencies.dispatch === undefined &&
    paths.length > 0;
  if (!eligible) return { adapters: [], async cleanup() {} };
  const installation = await discoverPythonInstallation(options.repositoryRoot);
  if (installation.status === "absent") {
    const fileCount = countUncheckedPythonFiles(
      paths,
      dispatchContext.policyForFile,
    );
    if (fileCount > 0) state.pythonCoverageNotice = { fileCount };
  }
  return {
    adapters: adaptersFor(installation),
    async cleanup() {
      if (installation.status === "available") await installation.cleanup();
    },
  };
}
