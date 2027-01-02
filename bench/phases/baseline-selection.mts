import type {
  Baselines,
  BenchmarkEnvironment,
  BenchmarkRun,
} from "./benchmark-types.mjs";

import type * as Format from "./history-format.mjs";
import { loadModule } from "../support/load-module.mjs";

const { cell } = await loadModule<typeof Format>(
  import.meta.url,
  "./history-format.mts",
);

type Detail = [string, string | number | null | undefined];

function runnerDetails(environment?: BenchmarkEnvironment): Detail[] {
  const actions = environment?.githubActions;
  if (!actions) return [];
  return [
    ["Actions run", actions.runUrl],
    ["Actions job", actions.job],
    ["Runner type", actions.runnerEnvironment],
    ["Runner label", actions.runnerLabel],
    ["Runner image", actions.image],
    ["Runner image version", actions.imageVersion],
  ];
}

/** The labelled facts that a history entry records about its machine. */
export function environmentDetails(baseline: Baselines): Detail[] {
  const environment = baseline.environment;
  return [
    [
      "Origin",
      baseline.provenance ??
        (environment
          ? environment.githubActions
            ? "GitHub Actions"
            : "Local run"
          : undefined),
    ],
    ["Measured at (UTC)", environment?.capturedAt],
    ...(environment?.machine
      ? [["Machine", environment.machine] as [string, string]]
      : []),
    ["Source commit", environment?.commit],
    [
      "Uncommitted changes",
      environment?.workingTreeDirty == null
        ? null
        : environment.workingTreeDirty
          ? "Yes"
          : "No",
    ],
    ["Node.js", environment?.node],
    [
      "Platform / architecture",
      environment
        ? `${environment.platform} / ${environment.architecture}`
        : null,
    ],
    [
      "OS version / release",
      environment
        ? `${environment.osVersion} / ${environment.osRelease}`
        : null,
    ],
    ["CPU", environment?.cpuModels.join(", ") || null],
    ["Logical CPUs", environment?.logicalCpus],
    [
      "Memory visible to process (GiB)",
      environment ? (environment.memoryBytes / 1024 ** 3).toFixed(2) : null,
    ],
    ...runnerDetails(environment),
  ];
}

const matchingFields = [
  "Origin",
  "Node.js",
  "Platform / architecture",
  "OS version / release",
  "CPU",
  "Logical CPUs",
  "Memory visible to process (GiB)",
  "Runner type",
  "Runner label",
  "Runner image",
  "Runner image version",
];

/** The latest recorded run from the same kind of machine. */
export function matchingRun(
  runs: BenchmarkRun[],
  environment: BenchmarkEnvironment,
) {
  const current = Object.fromEntries(
    environmentDetails({ schemaVersion: 1, environment, fixtures: {} }).map(
      ([key, value]) => [key, cell(value)],
    ),
  );
  return runs.findLast((run) =>
    matchingFields.every((key) => {
      const expected = current[key];
      return expected === undefined
        ? run.details[key] === undefined
        : expected !== "Not recorded" && run.details[key] === expected;
    }),
  );
}

export function selectBaseline(
  runs: BenchmarkRun[],
  environment: BenchmarkEnvironment,
): BenchmarkRun {
  const match = matchingRun(runs, environment);
  if (!match)
    throw new Error(
      "No benchmark run with a matching environment. Use npm run benchmark:update to append an initial run for this environment; no regression comparison has passed.",
    );
  return match;
}
