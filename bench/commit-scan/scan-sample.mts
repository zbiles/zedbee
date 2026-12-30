import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { validScanVerdict } from "../../.github/actions/scan/verdict.mjs";
import { loadModule } from "../support/load-module.mjs";
import type { CommitBenchmarkOptions } from "./arguments.mjs";

import type { BenchmarkCli, CliFeatures } from "./benchmark-cli.mjs";

import type { BenchmarkFixture } from "./benchmark-fixture.mjs";

import type * as Observer from "./process-observer.mjs";

const { observeProcesses } = await loadModule<typeof Observer>(
  import.meta.url,
  "./process-observer.mts",
);

export interface SampleContext {
  options: CommitBenchmarkOptions;
  fixture: BenchmarkFixture;
  cli: BenchmarkCli;
  features: CliFeatures;
}

interface ScanReport {
  durationMs?: number;
  outcome: string;
  checks: { status?: string }[];
  mergeParents?: string[];
}

function scanArguments({ options, fixture, features }: SampleContext) {
  return [
    "scan",
    "--hook-invocation",
    ...(fixture.comparison === "merge" ? ["--merge"] : []),
    "--format",
    "json",
    ...(features.currentFlags
      ? ["--debug", "--source", "omit", "--messages", "source-free"]
      : [
          "--diagnostics",
          "--no-source",
          ...(features.sourceFreeMessages
            ? ["--diagnostic-messages", "source-free"]
            : []),
        ]),
    "--no-color",
    ...(options.execution === "local" ? ["--no-service"] : []),
    ...(options.cache === "uncached" ? ["--no-cache"] : []),
  ];
}

/** The running service's process, whose workers belong to the measurement. */
async function runningServicePid({
  cli,
}: SampleContext): Promise<number | undefined> {
  try {
    const status = JSON.parse(
      (await cli.invoke(["service", "status", "--format", "json"])).stdout,
    );
    if (status.state === "running" && Number.isSafeInteger(status.pid))
      return status.pid;
  } catch {
    /* A stopped service has no seed. */
  }
  return undefined;
}

function parseScanReport(
  stdout: string,
  exitCode: number | undefined,
  { comparison, comparisonParents }: BenchmarkFixture,
): ScanReport {
  let report: Partial<ScanReport> & { exitCode?: number };
  try {
    report = JSON.parse(stdout);
  } catch {
    throw Error("Selected CLI did not produce a canonical JSON report.");
  }
  if (
    !validScanVerdict(report.outcome, report.exitCode, exitCode) ||
    !Array.isArray(report.checks)
  )
    throw Error("Invalid benchmark scan report.");
  if (
    (comparison === "merge" &&
      JSON.stringify(report.mergeParents) !==
        JSON.stringify(comparisonParents)) ||
    (comparison === "commit" && report.mergeParents !== undefined)
  )
    throw Error("Benchmark scan selected the wrong comparison parents.");
  return report as ScanReport;
}

async function timeScan(context: SampleContext) {
  const { options, cli } = context;
  const roots: number[] = [];
  const servicePid =
    options.execution === "service"
      ? await runningServicePid(context)
      : undefined;
  if (servicePid !== undefined) roots.push(servicePid);
  const started = performance.now();
  const child = cli.invoke(scanArguments(context), true);
  if (child.pid !== undefined) roots.push(child.pid);
  const observer = observeProcesses({
    enabled: options.processSampling,
    complete: options.execution !== "service" || servicePid !== undefined,
    roots,
  });
  try {
    const result = await child;
    const wallMs = performance.now() - started;
    return { result, wallMs, observed: await observer.stop() };
  } finally {
    await observer.stop();
  }
}

/** Time one scan and keep its report and diagnostics under this label. */
export async function runBenchmarkSample(
  label: string,
  context: SampleContext,
) {
  const { options, fixture, cli } = context;
  if (options.cache !== "warm") {
    await cli.stopService();
    await rm(cli.cacheRoot, { recursive: true, force: true });
  }
  const { result, wallMs, observed } = await timeScan(context);
  const report = parseScanReport(result.stdout, result.exitCode, fixture);
  await writeFile(join(fixture.output, `${label}.json`), result.stdout);
  await writeFile(
    join(fixture.output, `${label}-diagnostics.txt`),
    result.stderr,
  );
  const countChecks = (status: string) =>
    report.checks.filter((check) => check.status === status).length;
  return {
    wallMs,
    scanMs: typeof report.durationMs === "number" ? report.durationMs : null,
    exitCode: result.exitCode ?? null,
    outcome: report.outcome,
    completedChecks: countChecks("completed"),
    incompleteChecks: countChecks("incomplete"),
    ...observed,
  };
}
