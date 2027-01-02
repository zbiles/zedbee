import assert from "node:assert/strict";
import { exactVersion } from "../../plugins/swarm/scripts/download-cli.mjs";

export function verifyUpgradeEvidence(evidence, identity, lastRelease) {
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
  assert.equal(
    evidence.upgradedFrom,
    lastRelease,
    "Release evidence must record a successful upgrade from the last release.",
  );
}
