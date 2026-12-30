import {
  renderPlanText,
  renderFixJson,
  renderResultText,
  renderWarnings,
} from "../../fixes/presentation.js";
import type { FixPlan, FixResult } from "../../fixes/types.js";
import { Environment } from "../../shared/settings/environment.js";
import {
  useStaticDashboard,
  deliverDashboard,
} from "../../reports/static-dashboard.js";
import { terminalColorEnabled } from "../../shared/ui/text/style.js";
import {
  closeExecutor,
  type FixCommandOptions,
  type FixReview,
  type FixRun,
} from "./run.js";

export async function renderResultDashboard(
  plan: FixPlan,
  result: FixResult,
  options: { readonly width: number; readonly color: boolean },
): Promise<void> {
  const { runInkFixResult } = await import("./screens/result-dashboard.js");
  await runInkFixResult(plan, result, options);
}

export function formatFor(options: FixCommandOptions): "text" | "json" {
  return options.format === "json" ? "json" : "text";
}

export function resultText(
  run: FixRun,
  plan: FixPlan,
  result: FixResult,
): string {
  const { options, io } = run;
  return renderResultText(
    plan,
    result,
    terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
  );
}

function writePlan(
  { options, io }: FixRun,
  { prepared, format, maintenance }: FixReview,
  exitCode: 0 | 1 | 2,
): void {
  if (format === "json") {
    io.writeStdout(renderFixJson(prepared.publicPlan, exitCode));
  } else {
    io.writeStdout(
      renderPlanText(
        prepared.publicPlan,
        maintenance.reportPath,
        terminalColorEnabled(options.color, io.stdoutIsTTY, io.env),
      ),
    );
  }
}

/** Shows the plan without applying it, with a closing note for text output. */
export async function finishWithoutApplying(
  run: FixRun,
  review: FixReview,
  exitCode: 0 | 1 | 2,
  note?: string,
): Promise<void> {
  const { io } = run;
  await closeExecutor(run);
  writePlan(run, review, exitCode);
  if (note !== undefined && review.format === "text") io.writeStdout(note);
  io.writeStderr(renderWarnings(review.maintenance.warnings));
}

export async function writeFixResult(
  run: FixRun,
  { prepared, format, maintenance }: FixReview,
  result: FixResult,
  exitCode: 0 | 1,
): Promise<void> {
  const { options, io, dependencies } = run;
  const writeResult = () =>
    io.writeStdout(resultText(run, prepared.publicPlan, result));
  if (format === "json") {
    io.writeStdout(renderFixJson(prepared.publicPlan, exitCode, { result }));
  } else if (useStaticDashboard(options.format, io)) {
    await deliverDashboard(
      () =>
        (dependencies.renderResultDashboard ?? renderResultDashboard)(
          prepared.publicPlan,
          result,
          {
            width: io.width,
            color: options.color && !new Environment(io.env).noColor,
          },
        ),
      writeResult,
    );
  } else writeResult();
  io.writeStderr(renderWarnings(maintenance.warnings));
}
