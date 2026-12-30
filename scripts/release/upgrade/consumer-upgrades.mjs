import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { rehearseOrdinaryChanges } from "./change-rehearsal.mjs";
import { createConsumerFixture, installFixture } from "./consumer-fixture.mjs";
import { rehearseHookRefresh } from "./hook-refresh-rehearsal.mjs";
import { upgradeConsumer } from "./consumer-upgrade.mjs";
import {
  assertPredecessorCoverage,
  previousUpgradeVersions,
} from "./prior-releases.mjs";

/**
 * Upgrade a consumer project from every pinned prior release and commit real
 * changes through its hook. Without an archive, the built checkout stands in
 * for the installed candidate.
 */
export function smokeConsumerUpgrades({
  root,
  version,
  scratch,
  archive,
  run,
  cache = join(scratch, "consumer-npm-cache"),
}) {
  assertPredecessorCoverage(root, version);
  const versions = previousUpgradeVersions(version);
  for (const previous of versions) {
    const iteration = mkdtempSync(join(scratch, `upgrade-${previous}-`));
    try {
      const consumer = createConsumerFixture({
        root,
        version,
        archive,
        run,
        previous,
        iteration,
        cache,
      });
      installFixture(consumer);
      upgradeConsumer(consumer);
      if (consumer.rehearsesHookRefresh) rehearseHookRefresh(consumer);
      rehearseOrdinaryChanges(consumer);
    } finally {
      rmSync(iteration, { recursive: true, force: true });
    }
  }
  return versions;
}
