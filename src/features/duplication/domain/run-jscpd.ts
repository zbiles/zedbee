import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import { jscpdOptions } from "../../../core/configuration/checks/duplication.js";
import { LIMITS } from "../../../shared/settings/limits.js";
import { createManagedOutputDirectory } from "../data/managed-output-directory.js";
import { writeManagedJsonConfig } from "../data/managed-json-config.js";
import {
  AnalyzerJobError,
  analyzerDiagnostic,
} from "../../../core/checks/failures/analyzer-diagnostics.js";
import { isAnalyzerWorker } from "../../../core/checks/contract/serialized-context.js";

const JSCPD_REPORT = "jscpd-report.json";

interface JscpdRun {
  readonly root: string;
  /** Repository-relative files to compare. */
  readonly files: readonly string[];
  readonly threshold: number;
  readonly settings: Parameters<typeof jscpdOptions>[0];
  readonly signal: AbortSignal;
}

async function execute(
  { root, files, signal }: JscpdRun,
  configPath: string,
): Promise<void> {
  const cliPath = fileURLToPath(import.meta.resolve("jscpd/run-jscpd.js"));
  const result = await execa(
    process.execPath,
    [cliPath, "--config", configPath, ...files.map((path) => join(root, path))],
    {
      cwd: root,
      shell: false,
      reject: false,
      stdin: "ignore",
      forceKillAfterDelay: LIMITS.processes.terminationGraceMs,
      killDescendants: !isAnalyzerWorker(),
      cancelSignal: signal,
    },
  );
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    throw new Error("Duplication analysis failed.", {
      cause: new AnalyzerJobError(
        analyzerDiagnostic({
          checkId: "duplication",
          operation: "collect",
          category: "abnormal-exit",
          exitCode: result.exitCode,
          signal: result.signal,
        }),
      ),
    });
  }
}

/**
 * Run jscpd and hand its raw JSON report to `use`, before its configuration
 * and output are removed.
 */
export async function withJscpdReport<T>(
  run: JscpdRun,
  use: (rawReport: unknown) => Promise<T>,
): Promise<T> {
  const output = await createManagedOutputDirectory("jscpd", [JSCPD_REPORT]);
  try {
    const managed = await writeManagedJsonConfig("jscpd", {
      ...jscpdOptions(run.settings),
      format: ["javascript", "jsx", "typescript", "tsx"],
      reporters: ["json"],
      output: output.path,
      threshold: run.threshold,
      silent: true,
      gitignore: true,
      // Explicit file arguments can otherwise yield ambiguous report basenames.
      absolute: true,
    });
    try {
      await execute(run, managed.path);
      return await use(await output.readJson(JSCPD_REPORT));
    } finally {
      await managed.cleanup();
    }
  } finally {
    await output.cleanup();
  }
}
