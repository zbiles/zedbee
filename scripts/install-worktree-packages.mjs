// Runs before every build, so a new worktree can build and test straight away.
import { installWorktreePackages } from "../src/checkout/worktree-packages.mjs";

try {
  await installWorktreePackages(process.cwd(), {
    report: (message) => console.error(message),
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
