import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { commandInvocation } from "../shared/command-invocation.mjs";
import { readJson } from "../shared/json-file.mjs";
import {
  assertPerformanceEvidence,
  assertReleaseTag,
  releaseReadiness,
} from "./release-readiness.mjs";
import { verificationSteps } from "./verification-steps.mjs";

function run(step, cwd, capture = false) {
  const environment =
    step.id === "tests" &&
    process.env.ZEDBEE_PACKAGE_MANAGER_UNDER_TEST === undefined
      ? { ...process.env, ZEDBEE_PACKAGE_MANAGER_UNDER_TEST: "npm" }
      : process.env;
  const invocation = commandInvocation(step.command, step.args);
  const result = spawnSync(invocation.executable, invocation.args, {
    cwd,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    env: { ...environment, ZEDBEE_TELEMETRY_DISABLED: "1" },
  });
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Verification failed at ${step.id}.`);
  }
  return result.stdout ?? "";
}

function gitRemotes(cwd) {
  const names = run(
    { id: "git-remotes", command: "git", args: ["remote"] },
    cwd,
    true,
  )
    .split(/\r?\n/u)
    .filter(Boolean);
  return names.flatMap((name) => {
    const result = spawnSync("git", ["remote", "get-url", "--all", name], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return result.status === 0
      ? result.stdout.split(/\r?\n/u).filter(Boolean)
      : [];
  });
}

function assertReleaseOnlyGates(cwd) {
  assertPerformanceEvidence();
  const sbom = run(
    {
      id: "sbom",
      command: "npm",
      args: ["sbom", "--sbom-format", "spdx"],
    },
    cwd,
    true,
  );
  const parsed = JSON.parse(sbom);
  if (parsed?.spdxVersion === undefined || parsed?.SPDXID === undefined) {
    throw new Error("Verification failed at sbom.");
  }
  const status = run(
    { id: "clean-status", command: "git", args: ["status", "--porcelain"] },
    cwd,
    true,
  );
  if (status !== "") throw new Error("Verification failed at clean-status.");
  if (process.env.ZEDBEE_CROSS_PLATFORM_EVIDENCE !== "verified") {
    throw new Error(
      "Release blocked: recorded successful Node 22/24 Ubuntu, macOS, and Windows verification is required, from CI or local machines.",
    );
  }
}

export function runVerification(mode, cwd = process.cwd()) {
  if (mode === "release") {
    const packageJson = readJson(resolve(cwd, "package.json"));
    assertReleaseTag(packageJson.version);
    const readiness = releaseReadiness(packageJson, gitRemotes(cwd));
    if (!readiness.ready) throw new Error(readiness.message);
  }
  process.stdout.write(
    "Benchmark smoke measures phases only; performance regression comparison is a separate gate.\n",
  );
  for (const step of verificationSteps(mode)) run(step, cwd);
  if (mode === "release") assertReleaseOnlyGates(cwd);
}
