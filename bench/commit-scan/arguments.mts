import { resolve } from "node:path";

export interface CommitBenchmarkOptions {
  cli: string;
  repository: string;
  baseline: string;
  target: string;
  comparison?: "commit" | "merge";
  output: string;
  execution: "local" | "service";
  cache: "uncached" | "fresh" | "warm";
  samples: number;
  processSampling: boolean;
  loadLabel: "idle" | "controlled";
}

const REQUIRED = ["cli", "repository", "baseline", "target", "output"];
/** Each optional setting: its default, then the values it accepts. */
const CHOICES = {
  comparison: ["commit", "merge"],
  execution: ["local", "service"],
  cache: ["fresh", "uncached", "warm"],
  "process-sampling": ["on", "off"],
  "load-label": ["idle", "controlled"],
} as const;
const ALLOWED = new Set([...REQUIRED, ...Object.keys(CHOICES), "samples"]);

function readFields(args: readonly string[]): Map<string, string> {
  const fields = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/u, "");
    const value = args[i + 1];
    if (
      !args[i]?.startsWith("--") ||
      !key ||
      !ALLOWED.has(key) ||
      !value ||
      value.startsWith("--") ||
      fields.has(key)
    )
      throw Error("Expected unique --option value benchmark arguments.");
    fields.set(key, value);
  }
  for (const key of REQUIRED)
    if (!fields.has(key)) throw Error(`Missing benchmark option: ${key}`);
  return fields;
}

const invalidMode = () => Error("Invalid benchmark mode or sample count.");

export function parseBenchmarkArguments(
  args: readonly string[],
): CommitBenchmarkOptions {
  const fields = readFields(args);
  const choice = <Name extends keyof typeof CHOICES>(name: Name) => {
    const choices: readonly (typeof CHOICES)[Name][number][] = CHOICES[name];
    const value = fields.get(name) ?? choices[0];
    const selected = choices.find((candidate) => candidate === value);
    if (selected === undefined) throw invalidMode();
    return selected;
  };
  const samples = Number(fields.get("samples") ?? "3");
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 50)
    throw invalidMode();
  return {
    cli: resolve(fields.get("cli")!),
    repository: resolve(fields.get("repository")!),
    baseline: fields.get("baseline")!,
    target: fields.get("target")!,
    output: resolve(fields.get("output")!),
    comparison: choice("comparison"),
    execution: choice("execution"),
    cache: choice("cache"),
    samples,
    processSampling: choice("process-sampling") === "on",
    loadLabel: choice("load-label"),
  };
}
