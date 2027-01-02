import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type * as Lifecycle from "./phases/lifecycle.mjs";
import type * as PhaseBenchmark from "./phases/phase-benchmark.mjs";
import { loadModule } from "./support/load-module.mjs";

// Performance comparisons start this path in the previous release's checkout
// too, so it must stay bench/run.mts.
const args = process.argv.slice(2);
const update = args.includes("--update");
const smoke =
  args.includes("--smoke") || process.env.ZEDBEE_BENCHMARK_MODE === "smoke";
const inProcessReference = args.includes("--in-process-reference");

function optionValue(name: string): string | undefined {
  return args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
}

async function runLifecycle(): Promise<void> {
  if (update || inProcessReference)
    throw new Error(
      "Lifecycle scenarios never overwrite historical phase targets.",
    );
  const repository = optionValue("--repository");
  if (!repository)
    throw new Error(
      "--lifecycle requires --repository <prepared Git fixture>.",
    );
  const concurrency = args.includes("--workers")
    ? Number(optionValue("--workers") ?? 2)
    : 2;
  if (concurrency !== 1 && concurrency !== 2 && concurrency !== 4)
    throw new Error("--workers must be 1, 2, or 4.");
  const { runLifecycleBenchmark } = await loadModule<typeof Lifecycle>(
    import.meta.url,
    "./phases/lifecycle.mts",
  );
  const result = await runLifecycleBenchmark({
    repositoryRoot: resolve(repository),
    concurrency,
    iterations: smoke ? 1 : 5,
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (args.includes("--lifecycle")) await runLifecycle();
else {
  if (inProcessReference && update)
    throw new Error(
      "Corrected in-process references never overwrite historical phase targets.",
    );
  const { runPhaseBenchmark } = await loadModule<typeof PhaseBenchmark>(
    import.meta.url,
    "./phases/phase-benchmark.mts",
  );
  await runPhaseBenchmark({
    historyDirectory: dirname(fileURLToPath(import.meta.url)),
    update,
    smoke,
    inProcessReference,
  });
}
