import { RELEASE_DIRECTORY } from "./release/release-identity.mjs";
import {
  createReleaseTag,
  describeReleaseTag,
  verifyReleaseTag,
} from "./release/release-tag.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(() => {
  const root = process.cwd();
  const [directory = RELEASE_DIRECTORY, flag] = process.argv.slice(2);
  const release = describeReleaseTag(root, directory);
  if (flag === "--verify-tag") {
    verifyReleaseTag(root, release);
    process.stdout.write(`Verified tested artifact for ${release.tag}.\n`);
    return;
  }
  if (flag !== undefined) throw new Error("Unknown release tag option.");
  createReleaseTag(root, release);
  process.stdout.write(`Created ${release.tag} for the tested archive.\n`);
});
