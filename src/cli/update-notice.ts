import { selectOutputFormat } from "../reports/output-format.js";
import type { RequestedOutputFormat } from "../scan/reporting-options.js";
import { ZEDBEE_VERSION } from "../shared/package-version.js";
import { terminalColorEnabled } from "../shared/ui/text/style.js";
import type { Invocation } from "./invocation.js";

interface NoticeOptions {
  readonly format?: RequestedOutputFormat;
  readonly color?: boolean;
}

/** Looks up a newer release now; the returned function prints it afterwards. */
export async function prepareUpdateNotice(
  commandName: string,
  { format = "auto", color = true }: NoticeOptions,
  { io, cwd }: Pick<Invocation, "io" | "cwd">,
): Promise<() => Promise<void>> {
  const { getUpdateNotice, renderUpdateNotice } =
    await import("../updates/notification.js");
  const notice = getUpdateNotice({
    env: io.env,
    isTTY: io.stdoutIsTTY,
    format,
    currentVersion: ZEDBEE_VERSION,
    nodeVersion: process.versions.node,
  });
  if (notice === undefined) return async () => {};
  const presentation = {
    cwd,
    color: terminalColorEnabled(color, io.stdoutIsTTY, io.env),
    indent:
      commandName === "scan" &&
      selectOutputFormat(format, {
        stdoutIsTTY: io.stdoutIsTTY,
        width: io.width,
        env: io.env,
      }) === "ink",
  };
  return async () => {
    try {
      io.writeStdout(await renderUpdateNotice(notice, presentation));
    } catch {
      /* A notice cannot change a command's result. */
    }
  };
}
