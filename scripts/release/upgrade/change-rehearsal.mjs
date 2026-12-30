import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../../shared/json-file.mjs";
import {
  DATA_PATH,
  E2E_TEST_PATH,
  OPENAPI_PATH,
  PASSING_E2E_TEST,
} from "./consumer-fixture.mjs";
import { commitStaged, commitThroughHook } from "./hook-commit.mjs";
import {
  assertChecksSkipped,
  COMPARED_CHECKS,
  findCheck,
} from "./hook-report.mjs";
import { rehearseTrackedWorktree } from "./tracked-worktree-rehearsal.mjs";

/** Do work while the e2e workspace has no installed dependencies. */
function withoutE2eInstallation({ e2e, iteration }, work) {
  const installation = join(e2e, "node_modules");
  const removed = join(iteration, "e2e-install");
  renameSync(installation, removed);
  try {
    work();
  } finally {
    renameSync(removed, installation);
  }
}

function writeWebValue({ web }, value) {
  writeFileSync(join(web, "value.ts"), `export const value = ${value};\n`);
}

function scanAgainst({ cliJson }, base, expectedStatuses) {
  return cliJson(
    ["scan", "--base", base, "--format", "json", "--no-service"],
    expectedStatuses,
  );
}

function commitAddedJavaScript(consumer) {
  const { fixture, git } = consumer;
  const path = "web/added.js";
  writeFileSync(join(fixture, path), "export const answer = 42;\n");
  git(["add", "--", path]);
  const report = commitStaged(consumer, "Supervised JavaScript hook");
  assert.equal(report.outcome, "pass");
  assert.equal(findCheck(report, "lint", "web")?.status, "completed");
}

/** Files no JavaScript check reads must leave lint and types skipped. */
function commitApiDocumentation(consumer) {
  const { fixture, git } = consumer;
  mkdirSync(join(fixture, "api"));
  writeFileSync(
    join(fixture, "api", "pyproject.toml"),
    '[project]\nname = "fixture"\n',
  );
  writeFileSync(join(fixture, OPENAPI_PATH), "openapi: 3.1.1\n");
  git(["add", "api/pyproject.toml", OPENAPI_PATH]);
  const report = commitStaged(
    consumer,
    "API manifest and OpenAPI documentation",
  );
  assert.equal(report.outcome, "pass");
  assert.equal(report.changedFileCount, 2);
  for (const id of COMPARED_CHECKS) {
    const checks = report.checks.filter((check) => check.checkId === id);
    assert.ok(
      checks.length > 0 && checks.every((check) => check.status === "skipped"),
    );
  }
}

/** Rehearse a real committed range independently of the staged hook. */
function scanCommittedRange(consumer) {
  const { fixture, git } = consumer;
  git(["branch", "base-scan-smoke"]);
  writeJson(join(fixture, DATA_PATH), { value: 2 });
  writeWebValue(consumer, 3);
  commitThroughHook(consumer, [DATA_PATH, "web/value.ts"], {
    workspace: "web",
    healthySibling: "e2e",
  });
  withoutE2eInstallation(consumer, () => {
    const report = scanAgainst(consumer, "base-scan-smoke");
    assert.equal(report.mode, "base");
    assert.equal(report.outcome, "pass");
    assertChecksSkipped(report, "e2e");
  });
}

/** The same JSON becomes a genuine compiler input through an import. */
function scanRequiredInstallation(consumer) {
  const { fixture, git } = consumer;
  const consumerPath = "e2e/data-consumer.ts";
  writeFileSync(
    join(fixture, consumerPath),
    'import data from "../docs/data.json";\nexport const selected = data.value;\n',
  );
  commitThroughHook(consumer, [consumerPath], { workspace: "e2e" });
  git(["branch", "base-scan-required"]);
  writeJson(join(fixture, DATA_PATH), { value: 3 });
  commitThroughHook(consumer, [DATA_PATH], { workspace: "e2e" });
  withoutE2eInstallation(consumer, () => {
    const report = scanAgainst(consumer, "base-scan-required", [2]);
    assert.equal(report.outcome, "incomplete");
    assert.equal(
      findCheck(report, "types", "e2e")?.error?.code,
      "COMPARISON_INSTALLATION_UNAVAILABLE",
    );
  });
}

function commitTestChanges(consumer) {
  const path = join(consumer.fixture, E2E_TEST_PATH);
  writeFileSync(path, PASSING_E2E_TEST.replace("toBe(1)", "toEqual(1)"));
  commitThroughHook(consumer, [E2E_TEST_PATH], { workspace: "e2e" });
  writeFileSync(path, PASSING_E2E_TEST + "export const broken: string = 1;\n");
  commitThroughHook(consumer, [E2E_TEST_PATH], {
    workspace: "e2e",
    error: true,
  });
}

/** The staged type error must also read clearly in the default output. */
function assertBlockedVerdict({ hook, git }) {
  const savedHook = readFileSync(hook, "utf8");
  writeFileSync(hook, savedHook.replace(" --format json", ""));
  try {
    const output = git(
      ["commit", "--no-gpg-sign", "-m", "Verify blocked verdict"],
      { expectedStatuses: [1], combinedOutput: true },
    );
    const verdict = output.split("SCAN RESULT")[1];
    assert.match(
      verdict ?? "",
      /COMMIT BLOCKED\s+TypeScript · typescript\/TS2322\s+e2e\/example\.spec\.ts:\d+:\d+/u,
    );
  } finally {
    writeFileSync(hook, savedHook);
  }
}

/** Commit the kinds of change an upgraded project makes every day. */
export function rehearseOrdinaryChanges(consumer) {
  const { archive, hook, stockHook, rehearsesOldestRelease } = consumer;
  const packedOldest = archive !== undefined && rehearsesOldestRelease;
  withoutE2eInstallation(consumer, () => {
    writeWebValue(consumer, 2);
    commitThroughHook(consumer, ["web/value.ts"], {
      workspace: "web",
      skipped: "e2e",
    });
    if (packedOldest) commitAddedJavaScript(consumer);
    commitApiDocumentation(consumer);
  });
  scanCommittedRange(consumer);
  if (packedOldest) {
    scanRequiredInstallation(consumer);
    // Restore the stock previous hook before testing managed-hook migration.
    writeFileSync(hook, stockHook);
    rehearseTrackedWorktree(consumer);
  }
  commitTestChanges(consumer);
  if (rehearsesOldestRelease) assertBlockedVerdict(consumer);
}
