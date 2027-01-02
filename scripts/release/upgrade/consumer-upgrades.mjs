import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { rehearseOrdinaryChanges } from "./change-rehearsal.mjs";
import { createConsumerFixture, installFixture } from "./consumer-fixture.mjs";
import { rehearseHookRefresh } from "./hook-refresh-rehearsal.mjs";
import { upgradeConsumer } from "./consumer-upgrade.mjs";

/**
 * Upgrade a consumer project from the previous release and commit real changes
 * through its hook. Without an archive, the built checkout stands in
 * for the installed candidate.
 */
export function smokeConsumerUpgrade({
  root,
  version,
  previous,
  scratch,
  archive,
  run,
  cache = join(scratch, "consumer-npm-cache"),
}) {
  const iteration = mkdtempSync(join(scratch, `upgrade-${previous}-`));
  try {
    const consumer = createConsumerFixture({
      root,
      version,
      previous,
      archive,
      run,
      iteration,
      cache,
    });
    installFixture(consumer);
    upgradeConsumer(consumer);
    if (consumer.packed) rehearseHookRefresh(consumer);
    rehearseOrdinaryChanges(consumer);
  } finally {
    rmSync(iteration, { recursive: true, force: true });
  }
}
