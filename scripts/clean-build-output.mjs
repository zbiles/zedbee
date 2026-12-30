import { cleanBuildOutput } from "./build/build-output.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(() => cleanBuildOutput());
