import { isFileNotFound } from "../../../shared/path-errors.js";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { GitClient } from "../../../core/git/client.js";
import { type ScanReport } from "../../reports/index.js";
import { checkCoverage } from "../domain/report/sections/check-coverage.js";
import { pythonCoverageNotices } from "../domain/report/sections/python-coverage.js";
import { type TerminalPresentation } from "../domain/report/presentation.js";
import { countLabel } from "../../../shared/count-label.js";

export async function isRebase(root: string): Promise<boolean> {
  try {
    const gitDir = (
      await new GitClient(root).run(["rev-parse", "--absolute-git-dir"])
    ).stdout.replace(/\r?\n$/u, "");
    const kind = async (
      path: string,
    ): Promise<"file" | "directory" | "missing" | "unknown"> => {
      try {
        const entry = await stat(path);
        return entry.isFile()
          ? "file"
          : entry.isDirectory()
            ? "directory"
            : "unknown";
      } catch (error) {
        return isFileNotFound(error) ? "missing" : "unknown";
      }
    };
    const merge = await kind(join(gitDir, "rebase-merge"));
    if (merge === "directory") return true;
    if (merge !== "missing") return false;
    if ((await kind(join(gitDir, "rebase-apply"))) !== "directory")
      return false;
    return (
      (await kind(join(gitDir, "rebase-apply", "rebasing"))) === "file" &&
      (await kind(join(gitDir, "rebase-apply", "applying"))) === "missing"
    );
  } catch {
    return false;
  }
}

export function compactRebaseLine(
  report: ScanReport,
  presentation: TerminalPresentation,
): string | undefined {
  const clean =
    report.outcome === "pass" &&
    report.exitCode === 0 &&
    report.summary.findings.length === 0 &&
    report.summary.warnings === 0 &&
    report.summary.incomplete === 0 &&
    report.checks.every(
      (check) =>
        check.error === undefined &&
        check.status !== "incomplete" &&
        !check.skipReason?.startsWith("No project owner") &&
        (check.eslintAnalysis?.excludedFiles ?? 0) === 0 &&
        (check.eslintAnalysis?.ignoredFiles ?? 0) === 0 &&
        check.eslintAnalysis?.messageNotice === undefined &&
        (check.formattingCoverage?.ignoredFiles ?? 0) === 0 &&
        (check.formattingCoverage?.unsupportedFiles ?? 0) === 0,
    ) &&
    report.hookUpdate === undefined &&
    report.networkDisclosures.length === 0 &&
    (report.partlyStagedPaths?.length ?? 0) === 0 &&
    presentation.warnings.length === 0 &&
    !presentation.completeOutputFallback;
  if (!clean) return undefined;
  const { completed, skipped } = checkCoverage(report);
  const result =
    report.changedFileCount === 0
      ? "Swarm: no staged changes; committed content was not checked."
      : `Swarm: rebase hook passed (${countLabel(completed, "check")} ran, ${skipped} skipped).`;
  return [result, ...pythonCoverageNotices(report)].join(" ");
}
