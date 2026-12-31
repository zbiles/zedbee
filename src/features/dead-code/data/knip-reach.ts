import { posix } from "node:path";
import { hasIgnoredDirectorySegment } from "../../../core/files/ignored-directories.js";
import { pinnedKnipModuleUrl } from "../../../core/checks/contract/managed-knip.js";
import { VIRTUAL_ROOT } from "./virtual-snapshot.js";

type AnalyzeFile = (...file: unknown[]) => readonly string[] | undefined;

interface Principal {
  addProjectPath(path: string): void;
  walkAndAnalyze(analyzeFile: AnalyzeFile): void;
}

function inIgnoredFolder(path: string): boolean {
  return hasIgnoredDirectorySegment(posix.relative(VIRTUAL_ROOT, path));
}

/**
 * Knip notes which exports a file uses only when that file is in the project.
 * Code in folders like generated is not, so it joins once an import reaches it.
 */
export async function followIgnoredFolders(): Promise<void> {
  const { ProjectPrincipal } = (await import(
    pinnedKnipModuleUrl("ProjectPrincipal.js")
  )) as { ProjectPrincipal?: { prototype: Principal } };
  if (typeof ProjectPrincipal?.prototype.walkAndAnalyze !== "function")
    throw new TypeError("Invalid pinned Knip project");
  const { prototype } = ProjectPrincipal;
  const { walkAndAnalyze } = prototype;
  prototype.walkAndAnalyze = function (analyzeFile) {
    walkAndAnalyze.call(this, (...file) => {
      const reached = analyzeFile(...file);
      for (const path of reached ?? [])
        if (inIgnoredFolder(path)) this.addProjectPath(path);
      return reached;
    });
  };
}
