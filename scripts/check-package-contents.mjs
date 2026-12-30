import { checkPackageContents } from "./packaging/package-contents.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(() => {
  checkPackageContents(process.cwd());
  process.stdout.write("Core package contents passed.\n");
});
