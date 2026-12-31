import { jsonDocument } from "../../../shared/json-document.js";
import type { OutputFormat } from "../../../shared/command/flags.js";
import { serviceStatus, stopService } from "../domain/client.js";
import type { ServiceStatus } from "../domain/status-reply.js";
import type { CommandOutput } from "../../../shared/command/command-io.js";

function describe(status: ServiceStatus): string {
  switch (status.state) {
    case "running":
      return `Zedbee analyzer service is ${status.draining ? "draining" : "running"} (${status.activeSessions} active sessions, ${status.concurrency} workers).`;
    case "stopped":
      return "This Zedbee installation's analyzer service is stopped. Other installations run their own.";
    case "unavailable":
      return "Zedbee analyzer service is unavailable. It may be starting or stopping, so retry in a moment. To scan without it, use zedbee scan --no-service.";
  }
}

/** Management does not acquire an executor or start analysis. */
export async function executeServiceCommand(
  operation: "status" | "stop",
  format: OutputFormat,
  io: CommandOutput,
): Promise<0 | 2> {
  try {
    const status = await (operation === "status"
      ? serviceStatus()
      : stopService());
    const exitCode = status.state === "unavailable" ? 2 : 0;
    io.writeStdout(
      format === "json"
        ? jsonDocument("service", exitCode, status)
        : `${describe(status)}\n`,
    );
    return exitCode;
  } catch {
    io.writeStderr("Zedbee could not prove analyzer service cleanup.\n");
    return 2;
  }
}
