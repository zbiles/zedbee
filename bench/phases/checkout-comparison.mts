import { execFileSync, spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { jsonText } from "../../scripts/shared/json-file.mjs";
import { MAX_COMMAND_OUTPUT } from "../../scripts/shared/run-command.mjs";
import { loadModule } from "../support/load-module.mjs";
import type * as Comparison from "./report-comparison.mjs";

const { compareBenchmarkReports, emptyComparison } = await loadModule<
  typeof Comparison
>(import.meta.url, "./report-comparison.mts");

/** The previous reachable release, or HEAD's parent before a first release. */
export function selectPerformanceBase(repository: string): string {
  const git = (...args: string[]): string =>
    execFileSync("git", args, {
      cwd: repository,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  let parent: string;
  try {
    parent = git("rev-parse", "--verify", "HEAD^1");
  } catch {
    throw new Error(
      "Performance comparison unavailable: HEAD has no parent commit.",
    );
  }
  try {
    const tag = git(
      "describe",
      "--tags",
      "--match",
      "v*",
      "--abbrev=0",
      parent,
    );
    return git("rev-parse", "--verify", `${tag}^{commit}`);
  } catch {
    return parent;
  }
}

/** Run a checkout's own benchmark and keep its measurements beside the output. */
async function measureCheckout(
  root: string,
  label: string,
  output: string,
): Promise<unknown> {
  const child = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "bench/run.mts"],
    {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: MAX_COMMAND_OUTPUT,
      env: {
        ...process.env,
        ZEDBEE_TELEMETRY_DISABLED: "1",
        ZEDBEE_BENCHMARK_MODE: "smoke",
      },
    },
  );
  if (child.error || child.status !== 0)
    throw new Error(`${label} benchmark measurement failed.`, {
      cause: child.error,
    });
  const parsed: unknown = JSON.parse(child.stdout);
  await writeFile(`${output}.${label}.json`, jsonText(parsed));
  return parsed;
}

/**
 * Measure both checkouts one after the other. They share this machine and Node
 * version, but each uses its own dependencies and benchmark harness. Neither
 * writes history. A failed measurement is recorded, never treated as a pass.
 */
export async function compareCheckouts(options: {
  baseRoot: string;
  headRoot: string;
  output: string;
}): Promise<Comparison.PerformanceComparison> {
  const { baseRoot, headRoot, output } = options;
  let comparison: Comparison.PerformanceComparison;
  try {
    const base = await measureCheckout(baseRoot, "base", output);
    const head = await measureCheckout(headRoot, "head", output);
    comparison = compareBenchmarkReports(base, head);
  } catch (error) {
    comparison = {
      ...emptyComparison(
        "No regression comparison passed. See the measurement logs and retained reports.",
      ),
      unavailable: [
        error instanceof Error
          ? error.message
          : "Benchmark measurement failed.",
      ],
    };
  }
  await writeFile(output, jsonText(comparison));
  return comparison;
}
