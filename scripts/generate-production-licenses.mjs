import {
  generateProductionLicenseArtifacts,
  reportLicenseDenials,
} from "./licensing/license-artifacts.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(
  async () => {
    const { inventory, denied } = await generateProductionLicenseArtifacts(
      process.cwd(),
    );
    if (denied.length > 0) {
      reportLicenseDenials("Production license generation failed:", denied);
      return;
    }
    process.stdout.write(
      `Generated production license artifacts (${inventory.packages.length} packages).\n`,
    );
  },
  { failureExitCode: 2 },
);
