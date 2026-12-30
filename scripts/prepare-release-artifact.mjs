import {
  prepareReleaseArtifact,
  smokeTestRelease,
} from "./release/release-artifact.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(() => {
  const root = process.cwd();
  process.stdout.write(
    process.argv.includes("--smoke-only")
      ? `Smoke-tested ${smokeTestRelease(root)} including the consumer upgrade.\n`
      : `Prepared and smoke-tested ${prepareReleaseArtifact(root)}.\n`,
  );
});
