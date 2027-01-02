import type * as Arguments from "./commit-scan/arguments.mjs";
import type * as Benchmark from "./commit-scan/commit-scan-benchmark.mjs";
import { loadModule } from "./support/load-module.mjs";

const { parseBenchmarkArguments } = await loadModule<typeof Arguments>(
  import.meta.url,
  "./commit-scan/arguments.mts",
);
const { runCommitScanBenchmark } = await loadModule<typeof Benchmark>(
  import.meta.url,
  "./commit-scan/commit-scan-benchmark.mts",
);

try {
  const result = await runCommitScanBenchmark(
    parseBenchmarkArguments(process.argv.slice(2)),
  );
  console.log(
    JSON.stringify({
      samples: result.samples.length,
      medianWallMs: result.medianWallMs,
      version: result.version,
    }),
  );
} catch {
  console.error(
    "Commit scan benchmark failed; verify the explicit installation, disposable comparison and output directory.",
  );
  process.exitCode = 1;
}
