import { superviseRun } from "./release/supervised-run.mjs";

const result = await superviseRun(process.argv.slice(2));
if (result.timedOut) {
  process.stderr.write(
    "The complete local verification run exceeded its 60-minute limit.\n",
  );
}
process.exitCode = result.exitCode;
