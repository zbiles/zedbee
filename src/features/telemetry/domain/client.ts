import { launchBackgroundNode } from "../../../core/platform/background-node.js";
import { UserDirectories } from "../../../shared/settings/directories.js";
import {
  Environment,
  type EnvironmentVariables,
} from "../../../shared/settings/environment.js";
import { callerContext } from "../data/ai-context.js";
import { CommandRun, type CommandTelemetry } from "./command-run.js";
import { DirectDelivery, QueuedDelivery } from "./delivery.js";
import { baseEvent, type CommandDescription } from "./event-fields.js";
import { telemetryContext } from "./policy.js";
import { TelemetryStore } from "../data/state.js";
import { sendTelemetry, type TelemetrySend } from "./transport.js";

const NOOP: CommandTelemetry = { summary() {}, finish() {}, async flush() {} };

function launchTelemetrySender(env: EnvironmentVariables): void {
  launchBackgroundNode(new URL("../worker.js", import.meta.url), env);
}

interface StartTelemetryOptions extends CommandDescription {
  /** Monotonic command start when collection is deferred until setup applies. */
  startedAt?: number;
  env: EnvironmentVariables;
  store?: TelemetryStore;
  launch?: () => void;
  send?: TelemetrySend;
}

export function startTelemetry(
  options: StartTelemetryOptions,
): CommandTelemetry {
  try {
    return createTelemetry(options);
  } catch {
    return NOOP;
  }
}

function createTelemetry(options: StartTelemetryOptions): CommandTelemetry {
  const { env, command } = options;
  const environment = new Environment(env);
  if (environment.telemetryDisabled) return NOOP;
  const store =
    options.store ??
    new TelemetryStore(new UserDirectories(environment).telemetry);
  const context = telemetryContext(environment);
  let state = store.read();
  if (state?.enabled === false) return NOOP;
  const ci = context.environment === "ci";
  if (!ci) state = store.initialize();
  if (state?.enabled === false || (!ci && !state?.installation_id)) return NOOP;
  /** Consent is reread before every use; it can be withdrawn mid-command. */
  const allowed = () => {
    try {
      return !environment.telemetryDisabled && store.read()?.enabled !== false;
    } catch {
      return false;
    }
  };
  const delivery = ci
    ? new DirectDelivery(options.send ?? sendTelemetry, allowed)
    : new QueuedDelivery(
        store,
        options.launch ?? (() => launchTelemetrySender(env)),
      );
  const run = new CommandRun({
    command,
    startedAt: options.startedAt ?? performance.now(),
    base: baseEvent(options, context, state?.installation_id),
    caller: callerContext(environment),
    delivery,
    allowed,
  });
  if (command === "scan") run.start();
  return {
    ...(command === "scan"
      ? {
          observeRepository: (root, cwd) => run.observeRepository(root, cwd),
          performanceSummary: (value) => run.recordPerformance(value),
          scanReport: (report) => run.recordReport(report),
        }
      : {}),
    summary: (value) => run.recordSummary(value),
    finish: (code) => run.finish(code),
    flush: (cancelled, signal) => delivery.flush(cancelled, signal),
  };
}
