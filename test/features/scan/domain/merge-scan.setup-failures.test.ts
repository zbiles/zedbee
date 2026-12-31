import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { runScan } from "../../../../src/features/scan/domain/run-scan.js";
import type { RunScanOptions } from "../../../../src/features/scan/domain/run-scan-options.js";
import { fixture } from "./merge-scan-fixture.js";

async function failureCode(
  repositoryRoot: string,
  options: Partial<RunScanOptions> = { merge: "auto" },
) {
  const report = await runScan({
    repositoryRoot,
    mergeEnvironment: {},
    cache: false,
    sourceExcerpts: "exclude",
    ...options,
  });
  expect(report.exitCode).toBe(2);
  return report.checks[0]?.error?.code;
}

it("names the real problem when no merge is in progress", async () => {
  const repo = await fixture();
  expect(await failureCode(repo.root, { merge: "auto", timeout: "nope" })).toBe(
    "GIT_LIMITS_INVALID",
  );
  expect(await failureCode(repo.root, { merge: "auto", timeout: "1ms" })).toBe(
    "GIT_HARD_TIMEOUT",
  );
  await writeFile(join(repo.root, ".git/index"), "damaged");
  expect(await failureCode(repo.root)).toBe("CHANGE_DISCOVERY_FAILED");
  expect(await failureCode(repo.root, { merge: "required" })).toBe(
    "MERGE_COMPARISON_FAILED",
  );
});

it("names a bad limit in a base scan", async () => {
  const repo = await fixture();
  expect(
    await failureCode(repo.root, { baseRef: "HEAD", timeout: "nope" }),
  ).toBe("GIT_LIMITS_INVALID");
});
