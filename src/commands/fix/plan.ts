import { FIXABLE_CHECK_IDS } from "../../checks/results/fix-candidate.js";
import { validConfigPath } from "../../configuration/selection-path.js";
import { FixApplyInterruptedError } from "../../fixes/apply-errors.js";
import { maintainPlan } from "../../fixes/plan-store.js";
import type { PreparedFixPlan, FixResult } from "../../fixes/types.js";
import { Environment } from "../../settings/environment.js";
import { LIMITS } from "../../settings/limits.js";
import { timeCommandStage } from "../shared/diagnostics.js";
import { formatFor } from "./output.js";
import {
  type FixRun,
  type FixReview,
  summarize,
  closeExecutor,
} from "./run.js";

/** Builds the plan. Undefined means the configuration path was rejected. */
export async function prepareFixPlan(
  run: FixRun,
): Promise<PreparedFixPlan | undefined> {
  const { options, io, dependencies, executor, stages } = run;
  const repositoryRoot = await timeCommandStage(stages, "repository", () =>
    dependencies.resolveRepositoryRoot(options.cwd),
  );
  const configPath =
    options.configPath === undefined
      ? undefined
      : validConfigPath(repositoryRoot, options.configPath);
  if (options.configPath !== undefined && configPath === undefined) {
    io.writeStderr(
      "Zedbee configuration must be a .jsonc file inside the repository.\n",
    );
    return undefined;
  }
  return timeCommandStage(stages, "analysis", () =>
    dependencies.buildFixPlan({
      executor,
      repositoryRoot,
      selectedChecks:
        options.check === undefined ? FIXABLE_CHECK_IDS : [options.check],
      ...(configPath === undefined ? {} : { configPath }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
    }),
  );
}

export async function reviewFixPlan(
  run: FixRun,
  prepared: PreparedFixPlan,
): Promise<FixReview> {
  const { options, dependencies, stages, diagnosticEntries } = run;
  summarize(run, {
    check_ids: [...prepared.publicPlan.selectedChecks],
    skipped_count: Math.min(
      LIMITS.telemetry.count,
      prepared.publicPlan.summary.skipped,
    ),
  });
  const format = formatFor(options);
  diagnosticEntries.push(
    ...(prepared.publicPlan.checks ?? []).flatMap((check) => check.issues),
  );
  const maintenance = await timeCommandStage(stages, "report", () =>
    maintainPlan(
      prepared,
      dependencies.store,
      format === "text",
      options.diagnostics === true,
    ),
  );
  run.reportMaintenance = maintenance.diagnostics;
  return { prepared, format, maintenance };
}

export function promptForFixPlan(
  { options, io, dependencies }: FixRun,
  { prepared, maintenance }: FixReview,
): Promise<boolean> {
  return dependencies.confirm(prepared.publicPlan, {
    width: io.width,
    color: options.color && !new Environment(io.env).noColor,
    animations: options.animations && !new Environment(io.env).noColor,
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    ...(maintenance.reportPath === undefined
      ? {}
      : { reportPath: maintenance.reportPath }),
  });
}

export async function applyConfirmedPlan(
  run: FixRun,
  prepared: PreparedFixPlan,
): Promise<FixResult> {
  const { options, dependencies, executor, stages, diagnosticEntries } = run;
  options.signal?.throwIfAborted();
  run.applying = prepared;
  const result = await timeCommandStage(stages, "apply", () =>
    dependencies.applyFixPlan(prepared, {
      executor,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.projectPrettierTrust === true
        ? { projectPrettierTrust: true }
        : {}),
    }),
  );
  run.appliedResult = result;
  summarize(run, {
    outcome: "applied",
    applied_count: Math.min(LIMITS.telemetry.count, result.appliedFixes),
  });
  diagnosticEntries.push(...result.issues);
  await closeExecutor(run);
  if (options.signal?.aborted) throw new FixApplyInterruptedError(result);
  return result;
}
