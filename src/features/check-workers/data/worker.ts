import { checkDefinition } from "../../../core/catalog/check-definitions.js";
import { hasOnlyFields } from "../../../shared/is-record.js";
import {
  executeAnalyzerRequest,
  type LoadedEngine,
} from "./execute-request.js";
import { markAnalyzerWorker } from "../../../core/checks/processes/analyzer-worker.js";
import {
  TYPESCRIPT_PARSER_CHECK_IDS,
  type AnalyzerRequest,
} from "./protocol.js";
import { sendWorkerReply } from "../../../core/checks/processes/send-worker-reply.js";
import {
  createAnalysisReuseSession,
  withAnalysisReuseSession,
  type AnalysisReuseSession,
} from "../../../core/findings/analysis-reuse.js";
import { importAnalysisSourceCapture } from "../../../core/files/source-transport.js";
import {
  withAnalysisSourceCapture,
  type AnalysisSourceCapture,
} from "../../../core/files/source-capture.js";
import { withAnalyzerRetentionState } from "../../../core/checks/processes/retention.js";
import type { Serializable } from "node:child_process";

markAnalyzerWorker();
let controller: AbortController | undefined;
let sessionId: string | undefined;
let reuse: AnalysisReuseSession | undefined;
let capture: AnalysisSourceCapture | undefined;
let busy = false;
let cancelled = false;
let retention = { retire: false };
const loaded = new Set<LoadedEngine>();
process.on("disconnect", () => controller?.abort());

process.on("message", (message: unknown) => {
  void receive(message).catch(() => process.exit(1));
});

async function receive(message: unknown): Promise<void> {
  if (hasOnlyFields(message, ["type"]) && message.type === "cancel") {
    cancelled = true;
    controller?.abort();
    if (!busy) process.exit(0);
    return;
  }
  if (
    hasOnlyFields(message, ["version", "type", "sessionId"]) &&
    message.version === 1 &&
    message.type === "release"
  ) {
    await releaseSession(message.sessionId);
    return;
  }
  bindSession(message);
  const identity = await executeAndReply(message);
  message = undefined;
  // The completed helper retains no request/result locals. Readiness contains
  // only IDs, so release may safely clear the session after this acknowledgement.
  await new Promise<void>((resolve) => setImmediate(resolve));
  busy = false;
  await sendWorkerReply({ ...identity, type: "ready" });
}

/** Clears everything one session retained, so that another may reuse this process. */
async function releaseSession(requested: unknown): Promise<void> {
  if (busy || requested !== sessionId) throw new Error("Invalid release");
  busy = true;
  const released = sessionId;
  await reuse?.close();
  await capture?.close();
  reuse = undefined;
  capture = undefined;
  sessionId = undefined;
  controller = undefined;
  if (loaded.has("syntax"))
    (await import("@typescript-eslint/parser")).clearCaches();
  if (loaded.has("formatting"))
    await (await import("prettier")).clearConfigCache();
  const retire = retention.retire;
  retention = { retire: false };
  busy = false;
  await sendWorkerReply({
    version: 1,
    type: "released",
    sessionId: released,
    retire,
  });
}

/** Accepts a job for the bound session; the first job binds a new one. */
function bindSession(
  message: unknown,
): asserts message is Record<string, unknown> {
  if (
    !hasOnlyFields(message, [
      "version",
      "type",
      "sessionId",
      "jobId",
      "request",
      "capture",
    ]) ||
    message.version !== 1 ||
    message.type !== "job" ||
    typeof message.sessionId !== "string" ||
    typeof message.jobId !== "string" ||
    busy
  )
    throw new Error("Invalid job envelope");
  if (
    sessionId !== undefined &&
    (message.sessionId !== sessionId || message.capture !== undefined)
  )
    throw new Error("Invalid session binding");
  busy = true;
  if (sessionId !== undefined) return;
  sessionId = message.sessionId;
  reuse = createAnalysisReuseSession();
  if (message.capture !== undefined)
    capture = importAnalysisSourceCapture(message.capture);
}

async function executeAndReply(message: Record<string, unknown>) {
  const identity = { version: 1, sessionId, jobId: message.jobId as string };
  controller = new AbortController();
  const request = message.request as AnalyzerRequest;
  if (TYPESCRIPT_PARSER_CHECK_IDS.has(request?.checkId)) loaded.add("syntax");
  if (checkDefinition(request?.checkId)?.engine === "prettier")
    loaded.add("formatting");
  const run = () =>
    withAnalysisReuseSession(reuse!, () =>
      withAnalyzerRetentionState(retention, () =>
        executeAnalyzerRequest(request, controller!.signal, loaded),
      ),
    );
  const executionStarted = performance.now();
  const response = capture
    ? await withAnalysisSourceCapture(capture, run)
    : await run();
  // The check has cleaned up after itself, and nobody reads its result now.
  if (cancelled) process.exit(0);
  await sendWorkerReply({
    ...identity,
    type: "result",
    response,
    workerMs: Math.max(0, Math.round(performance.now() - executionStarted)),
  } as Serializable);
  return identity;
}
