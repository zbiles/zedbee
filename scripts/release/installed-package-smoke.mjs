import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeJson } from "../shared/json-file.mjs";
import { INSTALLED_PACKAGE } from "../shared/package-identity.mjs";
import { runCommand } from "../shared/run-command.mjs";
import { withTemporaryDirectory } from "../shared/temporary-directory.mjs";

const PLAIN_JSON = ["--format", "json", "--no-color", "--no-animations"];

export function assertReleaseBaseScanReport(report, expected) {
  const hasExpectedFinding =
    report !== null &&
    typeof report === "object" &&
    Array.isArray(report.checks) &&
    report.checks.some(
      (check) =>
        check?.checkId === "formatting" &&
        Array.isArray(check.findings) &&
        check.findings.some(
          (finding) => finding?.location?.file === "branch.ts",
        ),
    );
  if (
    report === null ||
    typeof report !== "object" ||
    report.mode !== "base" ||
    report.baseline !== expected.baseline ||
    report.target !== expected.target ||
    report.requestedBase !== expected.baseline ||
    report.changedFileCount !== 1 ||
    report.outcome !== "blocked" ||
    report.exitCode !== 1 ||
    !hasExpectedFinding
  ) {
    throw new Error(
      "Installed CLI did not block the committed base-mode smoke scan.",
    );
  }
}

export function parseJson(value, label) {
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`${label} did not return valid JSON.`);
  }
}

function createReleaseFixture(root, manifest) {
  const fixture = join(root, "fixture");
  mkdirSync(fixture);
  const git = (args, label) =>
    runCommand("git", args, { cwd: fixture, label }).trim();
  const cli = (args, label, options) =>
    runCommand(
      process.execPath,
      [join(fixture, INSTALLED_PACKAGE, "dist", "cli.js"), ...args],
      { cwd: fixture, label, ...options },
    );
  return {
    fixture,
    manifest,
    git,
    cli,
    cliJson: (args, label, options) =>
      parseJson(cli(args, label, options), label),
    npmEnvironment: {
      ...process.env,
      npm_config_cache: join(root, "npm-cache"),
    },
  };
}

function installArchive({ fixture, manifest, git, npmEnvironment }, archive) {
  git(["init", "--initial-branch=main"], "Git initialization");
  git(
    ["config", "user.email", "zedbee-release@example.invalid"],
    "Git email configuration",
  );
  git(
    ["config", "user.name", "Zedbee Release Smoke Test"],
    "Git name configuration",
  );
  writeJson(join(fixture, "package.json"), {
    name: "zedbee-release-smoke",
    version: "1.0.0",
    private: true,
  });
  writeFileSync(join(fixture, ".gitignore"), "node_modules/\n");
  writeFileSync(
    join(fixture, "tsconfig.json"),
    '{"compilerOptions":{"strict":true},"include":["**/*.ts"]}\n',
  );
  runCommand(
    "npm",
    [
      "install",
      "--save-dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      archive,
    ],
    {
      cwd: fixture,
      env: npmEnvironment,
      label: "Exact tarball installation",
    },
  );
  const installed = parseJson(
    readFileSync(join(fixture, INSTALLED_PACKAGE, "package.json"), "utf8"),
    "Installed package manifest",
  );
  if (
    installed.name !== manifest.name ||
    installed.version !== manifest.version
  ) {
    throw new Error(
      "Installed package identity differs from the release artifact.",
    );
  }
  git(["add", "--all"], "Fixture staging");
  git(["commit", "--no-gpg-sign", "-m", "release fixture"], "Fixture commit");
}

function assertCliStarts({ cli, manifest }) {
  const version = cli(["--version"], "Installed CLI version");
  if (version.trim() !== manifest.version) {
    throw new Error("Installed CLI reported the wrong version.");
  }
  const help = cli(["--help"], "Installed CLI help");
  for (const command of ["init", "scan", "checks", "doctor"]) {
    if (!help.includes(command)) {
      throw new Error(`Installed CLI help is missing ${command}.`);
    }
  }
}

function assertInitialization({ fixture, cliJson }) {
  const initialized = cliJson(
    ["init", "--profile", "fast", "--hook", "raw", "--yes", ...PLAIN_JSON],
    "Installed CLI initialization",
  );
  if (initialized.applied !== true) {
    throw new Error("Installed CLI did not apply its initialization proposal.");
  }
  const hook = readFileSync(
    join(fixture, ".git", "hooks", "pre-commit"),
    "utf8",
  );
  if (
    !hook.includes(`start='${INSTALLED_PACKAGE}/dist/checkout/start.mjs'`) ||
    !hook.includes("scan --hook-invocation") ||
    !hook.includes("git rev-parse --show-toplevel")
  ) {
    throw new Error(
      "Installed CLI did not create the expected pre-commit hook.",
    );
  }
  const doctor = cliJson(
    ["doctor", "--format", "json"],
    "Installed CLI doctor",
  );
  if (doctor.exitCode !== 0) {
    throw new Error("Installed CLI doctor did not pass after initialization.");
  }
}

function assertBaseScanBlocks({ fixture, git, cliJson }) {
  git(["add", "--all"], "Base-mode fixture staging");
  git(
    ["commit", "--no-gpg-sign", "-m", "base-mode fixture policy"],
    "Base-mode fixture commit",
  );
  const baseline = git(["rev-parse", "HEAD"], "Base-mode baseline resolution");
  writeFileSync(join(fixture, "branch.ts"), "export const branch={value:1}\n");
  git(["add", "--", "branch.ts"], "Base-mode finding staging");
  git(
    [
      "commit",
      "--no-gpg-sign",
      "--no-verify",
      "-m",
      "base-mode committed finding",
    ],
    "Base-mode finding commit",
  );
  const target = git(["rev-parse", "HEAD"], "Base-mode target resolution");
  const report = cliJson(
    ["scan", "--base", baseline, ...PLAIN_JSON],
    "Installed CLI committed base-mode scan",
    { expectedStatuses: [1] },
  );
  assertReleaseBaseScanReport(report, { baseline, target });
}

function assertStagedScanPasses({ fixture, git, cliJson }) {
  writeFileSync(join(fixture, "value.ts"), "export const value = 1;\n");
  git(["add", "--", "value.ts"], "Scan fixture staging");
  const report = cliJson(["scan", ...PLAIN_JSON], "Installed CLI scan");
  if (report.outcome !== "pass" || report.exitCode !== 0) {
    throw new Error("Installed CLI did not pass its staged smoke scan.");
  }
}

/** Install the exact archive in a new project and use it as a person would. */
export function smokeInstalledPackage(archive, manifest) {
  withTemporaryDirectory("zedbee-release-smoke-", (root) => {
    const context = createReleaseFixture(root, manifest);
    installArchive(context, archive);
    assertCliStarts(context);
    assertInitialization(context);
    assertBaseScanBlocks(context);
    assertStagedScanPasses(context);
  });
}
