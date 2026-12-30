import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadModule } from "../support/load-module.mjs";
import type * as Selection from "./baseline-selection.mjs";
import type { Baselines, BenchmarkRun } from "./benchmark-types.mjs";

import type * as Format from "./history-format.mjs";
import type * as Parser from "./history-parser.mjs";

const { cell, historyIntroduction, phaseLabel } = await loadModule<
  typeof Format
>(import.meta.url, "./history-format.mts");
const { environmentDetails, matchingRun } = await loadModule<typeof Selection>(
  import.meta.url,
  "./baseline-selection.mts",
);
const { parseBenchmarkHistory } = await loadModule<typeof Parser>(
  import.meta.url,
  "./history-parser.mts",
);

function deltaText(current: number, previous: number): string {
  const delta = Math.round((current - previous) * 10_000) / 10_000;
  const prefix = delta > 0 ? "+" : "";
  return `${prefix}${delta} ms (${previous === 0 ? "previously 0" : `${prefix}${(((current - previous) / previous) * 100).toFixed(2)}%`})`;
}

function runTitle({ environment }: Baselines): string {
  return environment
    ? `${environment.capturedAt} — ${environment.githubActions ? "GitHub Actions" : (environment.machine ?? "Local")} / ${environment.cpuModels.join(", ")} / ${environment.memoryBytes / 1024 ** 3} GiB`
    : "Historical GitHub Actions — measurement date unrecorded";
}

function resultLines(baseline: Baselines): string[] {
  return Object.entries(baseline.fixtures).flatMap(([fixture, phases]) => [
    `#### ${cell(fixture)} fixture`,
    "",
    "| Phase | First batch (ms) | Subsequent batch (ms) |",
    "| --- | ---: | ---: |",
    ...Object.entries(phases).map(
      ([name, value]) =>
        `| ${cell(phaseLabel(name))} | ${value.coldMs} | ${value.warmMs} |`,
    ),
    "",
  ]);
}

function changeLines(baseline: Baselines, previous?: BenchmarkRun): string[] {
  if (!previous)
    return [
      "No earlier run has matching recorded environment details. These measurements establish a starting point for this environment.",
      "",
    ];
  const rows = Object.entries(baseline.fixtures).flatMap(([fixture, phases]) =>
    Object.entries(phases).map(([name, value]) => {
      const before = previous.fixtures[fixture]?.[name];
      return `| ${cell(fixture)} / ${cell(phaseLabel(name))} | ${before ? deltaText(value.coldMs, before.coldMs) : "New phase"} | ${before ? deltaText(value.warmMs, before.warmMs) : "New phase"} |`;
    }),
  );
  return [
    `Compared with: ${cell(previous.title)}.`,
    "",
    "| Fixture / phase | First batch change | Subsequent batch change |",
    "| --- | ---: | ---: |",
    ...rows,
    "",
  ];
}

export function renderBenchmarkRun(
  baseline: Baselines,
  previous?: BenchmarkRun,
): string {
  return [
    `## Run: ${cell(runTitle(baseline))}`,
    "",
    "### Measurement environment",
    "",
    "| Detail | Recorded value |",
    "| --- | --- |",
    ...environmentDetails(baseline).map(
      ([label, value]) => `| ${label} | ${cell(value)} |`,
    ),
    "",
    "### Results",
    "",
    ...resultLines(baseline),
    "### Change from previous matching environment",
    "",
    ...changeLines(baseline, previous),
  ].join("\n");
}

export function renderBaselineReport(baseline: Baselines): string {
  return historyIntroduction + renderBenchmarkRun(baseline);
}

export async function writeBaselineReport(
  directory: string,
  baseline: Baselines,
): Promise<void> {
  const path = join(directory, "README.md");
  let existing: string;
  try {
    existing = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(path, renderBaselineReport(baseline));
    return;
  }
  const runs = parseBenchmarkHistory(existing);
  const previous = baseline.environment
    ? matchingRun(runs, baseline.environment)
    : undefined;
  const entry = renderBenchmarkRun(baseline, previous);
  // Validate the complete document before writing; never replace prior results.
  parseBenchmarkHistory(existing + "\n" + entry);
  await appendFile(path, "\n" + entry);
}
