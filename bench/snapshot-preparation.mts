import type * as Coordinator from "./snapshot/coordinator.mjs";
import type * as Options from "./snapshot/coordinator-options.mjs";
import type * as Worker from "./snapshot/preparation-worker.mjs";
import { loadModule } from "./support/load-module.mjs";

const { parseCoordinatorOptions, readOption } = await loadModule<
  typeof Options
>(import.meta.url, "./snapshot/coordinator-options.mts");
const args = process.argv.slice(2);

if (args.includes("--worker")) {
  // Load nothing but the requested build beside the worker itself.
  const { measurePreparation } = await loadModule<typeof Worker>(
    import.meta.url,
    "./snapshot/preparation-worker.mts",
  );
  const result = await measurePreparation(
    readOption(args, "--implementation-root"),
    readOption(args, "--repository"),
  );
  process.stdout.write(JSON.stringify(result));
} else {
  const { coordinateMeasurements } = await loadModule<typeof Coordinator>(
    import.meta.url,
    "./snapshot/coordinator.mts",
  );
  await coordinateMeasurements(parseCoordinatorOptions(args));
}
