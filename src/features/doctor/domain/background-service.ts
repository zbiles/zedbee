import { DEFAULT_FORMATTING_SETTINGS } from "#src/core/configuration/checks/formatting.js";
import {
  ServicePathTooLongError,
  type acquireServiceExecutor,
} from "#src/features/service/index.js";
import type {
  Diagnostic,
  DiagnosticContext,
} from "../contract/diagnostic-types.js";

/** Runs one tiny task through the service, as a scan would. */
export async function probeBackgroundService(
  _context: DiagnosticContext,
  dependencies: {
    readonly acquireServiceExecutor: typeof acquireServiceExecutor;
  },
): Promise<Diagnostic> {
  try {
    const executor = await dependencies.acquireServiceExecutor();
    try {
      const session = await executor.openSession();
      try {
        const result = await session.run({
          version: 1,
          checkId: "formatting",
          operation: "format-working-source",
          input: {
            file: "zedbee-doctor-probe.js",
            source: "const zedbeeDoctor=true",
            settings: DEFAULT_FORMATTING_SETTINGS,
          },
        });
        if (result !== "const zedbeeDoctor = true;\n")
          throw new Error("Unexpected service probe result.");
      } finally {
        await session.close();
      }
    } finally {
      await executor.close();
    }
    return {
      id: "background-service",
      status: "pass",
      message:
        "The background service completed a small synthetic formatting task and released its session; this does not verify a full scan.",
    };
  } catch (error) {
    if (error instanceof ServicePathTooLongError)
      return {
        id: "background-service",
        status: "warning",
        message:
          "The temporary folder's path is too long for the background service, so commands run without it. Results are the same, but repeat scans are slower.",
        remediation:
          "Set TMPDIR to a folder with a shorter path to use the background service.",
      };
    return {
      id: "background-service",
      status: "fail",
      message:
        "The background service could not complete and clean up its synthetic formatting task.",
      remediation:
        "Check zedbee service status and retry zedbee doctor. Use zedbee scan --no-service to bypass the background service.",
    };
  }
}
