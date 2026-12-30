import { resolve } from "node:path";
import { runCommandLine } from "../scripts/shared/entry-point.mjs";
import { jsonText } from "../scripts/shared/json-file.mjs";
import type * as CheckoutComparison from "./phases/checkout-comparison.mjs";
import { loadModule } from "./support/load-module.mjs";

const { compareCheckouts, selectPerformanceBase } = await loadModule<
  typeof CheckoutComparison
>(import.meta.url, "./phases/checkout-comparison.mts");

function pathArgument(name: string): string {
  const index = process.argv.indexOf(name);
  const value = process.argv[index + 1];
  if (index < 0 || !value || value.startsWith("--"))
    throw new Error(`Required argument: ${name} <path>.`);
  return resolve(value);
}

await runCommandLine(async () => {
  const headRoot = process.cwd();
  if (process.argv.includes("--select-base")) {
    process.stdout.write(`${selectPerformanceBase(headRoot)}\n`);
    return;
  }
  const baseRoot = pathArgument("--base-root");
  const output = pathArgument("--output");
  if (baseRoot === headRoot)
    throw new Error("Base and head checkouts must differ.");
  const comparison = await compareCheckouts({ baseRoot, headRoot, output });
  process.stdout.write(jsonText(comparison));
  if (comparison.status !== "passed")
    throw new Error(`Performance gate ${comparison.status}; see ${output}.`);
});
