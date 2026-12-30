import assert from "node:assert/strict";
import { exactVersion } from "../../plugins/swarm/scripts/download-cli.mjs";
import { previousUpgradeVersions } from "./upgrade/prior-releases.mjs";

export function verifyUpgradeEvidence(evidence, identity) {
  for (const key of ["commit", "version", "sha256"])
    assert.equal(
      evidence?.[key],
      identity[key],
      `Release evidence has a different ${key}.`,
    );
  assert.ok(exactVersion(identity.version), "Invalid release version.");
  if (evidence.runId !== undefined) {
    assert.equal(typeof evidence.runId, "string");
    assert.match(evidence.runId, /^[0-9]+$/u);
  }
  assert.deepEqual(
    evidence.upgradedFrom,
    previousUpgradeVersions(identity.version),
    "Release evidence must record successful upgrades from every configured prior version.",
  );
}
