import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runChangeAwareBenchmark } from "./change-aware/change-aware-benchmark.mjs";

// Run after npm run build; --reference accepts a trusted installed Zedbee package.
function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index < 0 ? fallback : process.argv[index + 1];
}

const reference = option("--reference", undefined);
const options = {
  candidate: resolve(
    option("--candidate", fileURLToPath(new URL("..", import.meta.url))),
  ),
  reference: reference === undefined ? undefined : resolve(reference),
  mode: option("--mode", "cold"),
  samples: Number(option("--samples", "10")),
  workers: Number(option("--workers", "2")),
  parallelScans: Number(option("--parallel", "1")),
  scenario: option("--scenario", undefined),
  diagnostics: process.argv.includes("--diagnostics"),
};
if (![1, 2].includes(options.parallelScans))
  throw Error("Parallel scans must be 1 or 2");
if (![1, 2, 4].includes(options.workers))
  throw Error("Workers must be 1, 2, or 4");
console.log(JSON.stringify(await runChangeAwareBenchmark(options), null, 2));
