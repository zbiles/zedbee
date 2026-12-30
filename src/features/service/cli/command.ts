import { jsonDocument } from "../../../shared/json-document.js";
import type { OutputFormat } from "../../../shared/command/flags.js";
import { serviceStatus, stopService } from "../domain/client.js";
import type { CommandOutput } from "../../../shared/command/command-io.js";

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
        : status.state === "running"
          ? `Zedbee analyzer service is ${status.draining ? "draining" : "running"} (${status.activeSessions} active sessions, ${status.concurrency} workers).\n`
          : `Zedbee analyzer service is ${status.state}.\n`,
    );
    return exitCode;
  } catch {
    io.writeStderr("Zedbee could not prove analyzer service cleanup.\n");
    return 2;
  }
}
