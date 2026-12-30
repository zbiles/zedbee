import {
  checkProductionLicenses,
  reportLicenseDenials,
} from "./licensing/license-artifacts.mjs";
import { runCommandLine } from "./shared/entry-point.mjs";

await runCommandLine(
  async () => {
    const { inventory, denied } = await checkProductionLicenses(process.cwd());
    if (denied.length > 0) {
      reportLicenseDenials("Production license check failed:", denied);
      return;
    }
    process.stdout.write(
      `Production license check passed (${inventory.packages.length} packages).\n`,
    );
  },
  { failureExitCode: 2 },
);
