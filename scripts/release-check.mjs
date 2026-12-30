import { resolve } from "node:path";
import { assertReleaseTag } from "./release/release-readiness.mjs";
import { runVerification } from "./release/verification.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";
import { readJson } from "./shared/json-file.mjs";

await runCommandLine(() => {
  if (process.argv.includes("--tag-check")) {
    assertReleaseTag(readJson(resolve(process.cwd(), "package.json")).version);
    process.stdout.write("Release tag check passed.\n");
    return;
  }
  const mode = process.argv.includes("--release") ? "release" : "verify";
  runVerification(mode);
  process.stdout.write(
    mode === "release"
      ? "Release verification passed.\n"
      : "Local verification passed.\n",
  );
});
