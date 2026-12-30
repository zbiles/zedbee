import type { CheckAdapter } from "../../checks/contract/adapter.js";
import { DEFAULT_CHECK_ADAPTERS } from "../../checks/contract/descriptors.js";
import type { PreparedCheckDispatch } from "../../checks/dispatch/dispatcher.js";
import {
  PYTHON_CHECKS,
  PYTHON_TARGET_ID,
  createPythonAdapters,
} from "../../checks/python/adapters.js";
import { discoverPythonInstallation } from "../../checks/python/installation.js";
import { pythonChangedPaths } from "../../checks/python/selection.js";
import { createPythonAnalysis } from "../../checks/python/session.js";
import { CheckIncompleteError } from "../../checks/results/incomplete-error.js";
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

/** Changed Python files that an enabled managed check would have covered. */
function uncoveredPythonFiles(
  { policyForFile }: SessionDispatchContext,
  paths: readonly string[],
): number {
  return new Set(
    paths.filter((path) =>
      PYTHON_CHECKS.some((checkId) => {
        const policy = policyForFile(checkId, path, "target");
        return (
          policy.severity !== "off" &&
          (checkId !== "formatting" ||
            policyForFile("formatting", path, "target").engine !== "project")
        );
      }),
    ),
  ).size;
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
    const fileCount = uncoveredPythonFiles(dispatchContext, paths);
    if (fileCount > 0) state.pythonCoverageNotice = { fileCount };
  }
  return {
    adapters: adaptersFor(installation),
    async cleanup() {
      if (installation.status === "available") await installation.cleanup();
    },
  };
}
