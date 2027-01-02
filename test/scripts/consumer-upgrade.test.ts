import { createGitRepository } from "../helpers/git-repository.js";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { verifyUpgradeEvidence } from "../../scripts/release/release-evidence.mjs";
import { smokeConsumerUpgrade } from "../../scripts/release/upgrade/consumer-upgrades.mjs";
import { newestEarlierVersion } from "../../scripts/release/upgrade/last-release.mjs";
import { assertUpgradeCommit } from "../../scripts/release/upgrade/hook-report.mjs";

describe("release upgrade evidence", () => {
  const lastRelease = "0.1.0-beta.24";
  const identity = {
    commit: "a".repeat(40),
    version: "0.1.0-beta.25",
    sha256: "b".repeat(64),
  };
  const evidence = {
    ...identity,
    upgradedFrom: lastRelease,
  };
  it("accepts the tested commit and archive", () => {
    expect(() =>
      verifyUpgradeEvidence(evidence, identity, lastRelease),
    ).not.toThrow();
  });
  it.each(["commit", "version", "sha256"] as const)(
    "rejects a changed %s",
    (key) => {
      expect(() =>
        verifyUpgradeEvidence(
          evidence,
          { ...identity, [key]: "changed" },
          lastRelease,
        ),
      ).toThrow(key);
    },
  );
  it.each([undefined, "0.1.0-beta.23"])(
    "rejects an upgrade from %s instead of the last release",
    (upgradedFrom) => {
      expect(() =>
        verifyUpgradeEvidence(
          { ...evidence, upgradedFrom },
          identity,
          lastRelease,
        ),
      ).toThrow(/successful upgrade from the last release/u);
    },
  );
});

describe("release test hook outcome", () => {
  const expected = { workspace: "web", files: 2, skipped: "e2e" };
  const checks = ["lint", "types"].flatMap((checkId) => [
    {
      checkId,
      target: "web",
      status: "completed",
      findings: [],
      comparisonContext: { status: "comparable" },
    },
    { checkId, target: "e2e", status: "skipped", findings: [] },
  ]);
  const report = {
    mode: "index",
    outcome: "pass",
    exitCode: 0,
    changedFileCount: 2,
    checks,
  };
  it("accepts an upgrade commit with the expected coverage", () => {
    expect(() => assertUpgradeCommit(report, expected)).not.toThrow();
  });
  it("rejects an incomplete comparison even if the hook reports a pass", () => {
    const incomplete = [...checks, { ...checks[0], status: "incomplete" }];
    expect(() =>
      assertUpgradeCommit({ ...report, checks: incomplete }, expected),
    ).toThrow();
  });
  it("rejects a pass when a real compiler error was staged", () => {
    expect(() =>
      assertUpgradeCommit(report, { ...expected, error: true }),
    ).toThrow();
  });
});

describe("the release an upgrade starts from", () => {
  it("is the newest published one, by version order", () => {
    const published = ["0.1.0-beta.9", "0.1.0-beta.24", "0.1.0-beta.10"];
    expect(newestEarlierVersion(published, "0.1.0-beta.25")).toBe(
      "0.1.0-beta.24",
    );
  });
  it("moves on by itself once the candidate is published", () => {
    const published = ["0.1.0-beta.24", "0.1.0-beta.25"];
    expect(newestEarlierVersion(published, "0.1.0-beta.25")).toBe(
      "0.1.0-beta.24",
    );
    expect(newestEarlierVersion(published, "0.1.0-beta.26")).toBe(
      "0.1.0-beta.25",
    );
  });
  it("must exist", () => {
    expect(() => newestEarlierVersion([], "0.1.0-beta.25")).toThrow(
      /No published release/u,
    );
  });
});

it("removes the owned upgrade fixture even if its first command fails", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", "{}");
  await repo.commitAll("predecessor");
  const scratch = await mkdtemp(join(tmpdir(), "zedbee-upgrade-test-"));
  try {
    expect(() =>
      smokeConsumerUpgrade({
        root: repo.root,
        version: "0.1.0-beta.25",
        previous: "0.1.0-beta.24",
        scratch,
        run() {
          throw new Error("simulated fixture failure");
        },
      }),
    ).toThrow("simulated fixture failure");
    expect(await readdir(scratch)).toEqual([]);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
