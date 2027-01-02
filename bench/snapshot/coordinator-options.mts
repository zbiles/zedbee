import { resolve } from "node:path";
import {
  CACHE_MODES,
  type CacheMode,
  EXECUTOR_MODES,
  type ExecutorMode,
  FIXTURE_SCENARIOS,
  FIXTURE_SIZES,
  GATED_SAMPLES,
} from "./matrix-values.mjs";

export function readOption(
  args: readonly string[],
  name: string,
  fallback?: string,
): string {
  const value = args[args.indexOf(name) + 1];
  if (!args.includes(name)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing ${name}`);
  }
  if (!value || value.startsWith("--")) throw new Error(`Invalid ${name}`);
  return value;
}

export function parseCoordinatorOptions(args: readonly string[]) {
  const option = (name: string, fallback?: string) =>
    readOption(args, name, fallback);
  const list = (name: string, choices: readonly unknown[]) =>
    option(name, choices.join(",")).split(",");
  const known = (values: string[], choices: readonly string[]) =>
    values.every((value) => choices.includes(value));

  const roots = [resolve(option("--implementation-root"))];
  if (args.includes("--baseline-root"))
    roots.unshift(resolve(option("--baseline-root")));
  const samples = Number(option("--samples", String(GATED_SAMPLES)));
  if (!Number.isSafeInteger(samples) || samples < 1)
    throw new Error("Invalid sample count");
  const sizes = list("--sizes", FIXTURE_SIZES).map(Number);
  const scenarios = list("--scenarios", FIXTURE_SCENARIOS);
  if (
    sizes.some((size) => !Number.isSafeInteger(size) || size < 1) ||
    !known(scenarios, FIXTURE_SCENARIOS)
  )
    throw new Error("Invalid fixtures");
  const kind = option("--kind", "all");
  if (!["preparation", "cli", "all"].includes(kind))
    throw new Error("Invalid benchmark kind");
  const cacheModes = list("--cache-modes", CACHE_MODES);
  const executorModes = list("--executor-modes", EXECUTOR_MODES);
  if (!known(cacheModes, CACHE_MODES) || !known(executorModes, EXECUTOR_MODES))
    throw new Error("Invalid benchmark mode");
  return {
    roots,
    samples,
    sizes,
    scenarios,
    kind,
    cacheModes: cacheModes as CacheMode[],
    executorModes: executorModes as ExecutorMode[],
    output: resolve(option("--output")),
    baselineCommit: option("--baseline-commit", ""),
    candidateCommit: option("--candidate-commit", ""),
  };
}

export type CoordinatorOptions = ReturnType<typeof parseCoordinatorOptions>;
