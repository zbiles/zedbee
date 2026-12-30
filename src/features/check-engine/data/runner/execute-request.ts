import { checkDefinition } from "../../../../core/catalog/check-definitions.js";
import { defined } from "../../../../shared/defined.js";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import type { AnalyzerDiagnostic } from "../../../../core/findings/analyzer-diagnostic.js";
import { captureDiagnosticDetails } from "../../../../core/checks/results/diagnostic-capture.js";
import { AnalyzerJobError } from "../../../../core/checks/results/diagnostics.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "../../../../core/checks/results/incomplete-error.js";
import { restoreCheckContext } from "../../../../core/checks/contract/serialized-context.js";
import {
  validateAnalyzerRequest,
  type AnalyzerRequest,
  type WorkingSourceInput,
} from "./protocol.js";
import { loadAnalyzerAdapter } from "./registry.js";

/** Engines this worker has loaded, whose process-wide state it must manage. */
export type LoadedEngine = "syntax" | "formatting" | "secrets";

type AdapterRequest = Exclude<
  AnalyzerRequest,
  { operation: "format-working-source" }
>;

/** Called once the engine is loaded, so later failures count as execution. */
type BeginExecution = () => void;

async function formatWorkingSource(
  input: WorkingSourceInput,
  begin: BeginExecution,
): Promise<string> {
  const { format } = await import("prettier");
  const { prettierParserFor } =
    await import("../../../../core/checks/applicability/formatting-paths.js");
  const { prettierOptions } =
    await import("../../../../core/configuration/checks/formatting.js");
  begin();
  const parser = prettierParserFor(input.file);
  if (parser === undefined) throw new TypeError("Unsupported formatting input");
  return format(input.source, {
    ...prettierOptions(input.settings),
    filepath: input.file,
    parser,
  });
}

/**
 * The public profiler is an owned Secretlint dependency, not a direct Zedbee
 * dependency. Its unused default observer retains file paths. Disable it before
 * any source analysis, only inside this worker.
 */
async function disableSecretlintProfiler(): Promise<void> {
  const require = createRequire(import.meta.resolve("@secretlint/core"));
  const { secretLintProfiler } = (await import(
    pathToFileURL(require.resolve("@secretlint/profiler")).href
  )) as {
    secretLintProfiler: { setEnabled(enabled: boolean): void };
  };
  secretLintProfiler.setEnabled(false);
}

async function runAdapter(
  request: AdapterRequest,
  signal: AbortSignal,
  loaded: Set<LoadedEngine>,
  begin: BeginExecution,
): Promise<unknown> {
  if (
    checkDefinition(request.checkId)?.engine === "@secretlint/core" &&
    !loaded.has("secrets")
  ) {
    await disableSecretlintProfiler();
    loaded.add("secrets");
  }
  const adapter = await loadAnalyzerAdapter(request.checkId);
  const context = restoreCheckContext(request.context, signal);
  begin();
  if (request.operation === "planFixes") {
    if (!adapter.planFixes) throw new TypeError("Unsupported fix operation");
    return adapter.planFixes(context, request.findings);
  }
  if (request.operation === "collect" && adapter.output === "observations")
    return captureDiagnosticDetails(context, () => adapter.collect(context));
  if (request.operation === "check" && adapter.output === "attributed-result")
    return adapter.check(context);
  throw new TypeError("Unsupported analyzer operation");
}

function diagnosticOf(error: unknown): AnalyzerDiagnostic | undefined {
  let cause = error;
  for (let depth = 0; depth < 4 && cause instanceof Error; depth++) {
    if (
      cause instanceof AnalyzerJobError ||
      cause instanceof CheckIncompleteError
    )
      return cause.diagnostic;
    cause = cause.cause;
  }
  return undefined;
}

/**
 * Only the existing deliberate display-safe incomplete contract crosses IPC.
 * Exception stacks, causes and dependency stderr are never copied.
 */
function failureResponse(
  error: unknown,
  phase: "startup" | "execution",
  aborted: boolean,
) {
  const diagnostic = diagnosticOf(error);
  const incomplete =
    error instanceof CheckIncompleteError
      ? incompleteErrorDetails(
          error,
          error.diagnostic !== undefined && aborted
            ? { ...error.diagnostic, category: "cancellation" }
            : error.diagnostic,
        )
      : undefined;
  return {
    version: 1,
    ok: false,
    category: aborted ? "cancellation" : (diagnostic?.category ?? phase),
    ...(diagnostic?.exitCode === undefined
      ? {}
      : { exitCode: diagnostic.exitCode }),
    ...(diagnostic?.signal === undefined ? {} : { signal: diagnostic.signal }),
    ...defined({ incomplete }),
  };
}

/** Runs one request inside the worker and describes the outcome for IPC. */
export async function executeAnalyzerRequest(
  request: AnalyzerRequest,
  signal: AbortSignal,
  loaded: Set<LoadedEngine>,
) {
  let phase: "startup" | "execution" = "startup";
  const begin = () => {
    phase = "execution";
    signal.throwIfAborted();
  };
  try {
    validateAnalyzerRequest(request);
    const result: unknown =
      request.operation === "format-working-source"
        ? await formatWorkingSource(request.input, begin)
        : await runAdapter(request, signal, loaded, begin);
    signal.throwIfAborted();
    return { version: 1, ok: true, result };
  } catch (error) {
    return failureResponse(error, phase, signal.aborted);
  }
}
