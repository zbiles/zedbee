import { execFileSync } from "node:child_process";
import { lt, rcompare, valid } from "semver";
import assert from "node:assert/strict";
import {
  mkdirSync,
  cpSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const historicalReleases = {
  "0.1.0-beta.15":
    "sha512-fMFVnN6GA4ACYQNyNcSYANnq37aZxBmWV0/P0xGa7tVDzdYQxSQqpTdxl8lG8LxWy099IMTfu2G6nx+tquRIbg==",
  "0.1.0-beta.18":
    "sha512-OFs3AP8RuF2Yu/XOsapCv1PfnWeAVjMYR/bT3osmL8WyUFpwpeN8wC208OtVleb1z8BTiXkymF1CZJK7SSBPlA==",
  "0.1.0-beta.19":
    "sha512-0DRp50E7OVIsoLZOu++PlsyAMSYmHu7avihtH936j5hCXCv9cN4+ks08iNKktLm6jLF2EGW9buGk48Whjj7CHQ==",
  "0.1.0-beta.20":
    "sha512-rhIbzcamxSH6vhCsFOR38uaxbMIZ5VkgIcc2cGlX0MX+Xr1+p6UF3qxJ092IoKUFCW6GiYdzrCoTh1bP8McPGQ==",
};
const predecessorReleases = {
  "0.1.0-beta.21":
    "sha512-3T6CJWOi2v4Oqr6bB8Rah16nV+6ZCfqPh8z9ZFbAYbZAcOdLXedFRbPMGsDO3oQVQu+0HCs1hBwjdrOuaLSGeA==",
  "0.1.0-beta.22":
    "sha512-Kx/TMgFkUxotRiu+O+alztLQ32nD+lMZzVYz4eW2b0RYw9+PNdWRcLjP0TL/7kdVMT1zQpa7xCv4FZylHg9pgA==",
  "0.1.0-beta.23":
    "sha512-d9cWfXO8i9ItPhG299sK9MRpJ/K6qJ1k4cGumuEHcPjlrxU3GkPhDq2aa3kiVl+zUsC/N0lt2Pl/7dyMkEZ6nQ==",
  "0.1.0-beta.24":
    "sha512-bMPxxbJqjoVjrAFvWlHNAwcyQO480Ci6frb/Hsp24O8VOogdm959OOIzyCxmwbzrVrPc+4n34TQ2HgNINcTAkg==",
};
const previousReleases = { ...historicalReleases, ...predecessorReleases };
const linkedWorktreeScenario = "0.1.0-beta.15";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const writeJson = (file, value) =>
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n");

export function assertUpgradeCommit(report, expected) {
  assert.equal(report.mode, "index");
  assert.equal(report.changedFileCount, expected.files);
  assert.equal(report.exitCode, expected.error ? 1 : 0);
  assert.equal(report.outcome, expected.error ? "blocked" : "pass");
  assert.ok(report.checks.every((check) => check.status !== "incomplete"));
  for (const id of ["lint", "types"]) {
    const check = report.checks.find(
      (check) => check.checkId === id && check.target === expected.workspace,
    );
    assert.equal(
      check?.status,
      "completed",
      `${id} must run in ${expected.workspace}`,
    );
    assert.equal(check.comparisonContext?.status, "comparable");
  }
  if (expected.healthySibling) {
    for (const id of ["lint", "types"]) {
      const sibling = report.checks.find(
        (check) =>
          check.checkId === id && check.target === expected.healthySibling,
      );
      assert.ok(
        sibling?.status === "skipped" ||
          (sibling?.status === "completed" &&
            sibling.comparisonContext?.status === "comparable"),
      );
    }
  }
  if (expected.skipped) {
    for (const id of ["lint", "types"]) {
      assert.ok(
        report.checks.some(
          (check) =>
            check.checkId === id &&
            check.target === expected.skipped &&
            check.status === "skipped",
        ),
      );
    }
  }
  if (expected.error) {
    assert.ok(
      report.checks.some(
        (check) =>
          check.target === expected.workspace &&
          check.findings.some(
            (finding) => finding.rule === "typescript/TS2322",
          ),
      ),
    );
  } else {
    assert.ok(report.checks.every((check) => check.findings.length === 0));
  }
}

export function previousUpgradeVersions(version) {
  return Object.keys(previousReleases).filter((previous) =>
    lt(previous, version),
  );
}

export function assertPredecessorCoverage(root, version) {
  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  assert.equal(
    git(["rev-parse", "--is-shallow-repository"]),
    "false",
    "Release verification requires complete Git history.",
  );
  const prior = git(["tag", "--list", "v*"])
    .split("\n")
    .map((tag) => tag.slice(1))
    .filter((tag) => valid(tag) === tag && lt(tag, version))
    .sort(rcompare)[0];
  assert.ok(
    prior && Object.hasOwn(previousReleases, prior),
    "Pin the immediate predecessor release before rehearsing an upgrade.",
  );
}

function smokeFreshLinkedWorktree({ hook, linked, git, cliRun }) {
  const setup = JSON.parse(
    cliRun([
      "init",
      "--hook",
      "tracked",
      "--workflow",
      "none",
      "--yes",
      "--format",
      "json",
    ]),
  );
  assert.equal(setup.applied, true);
  assert.equal(setup.proposal.hookActivation.status, "active");
  const runtime = setup.proposal.files.filter(({ relativePath }) =>
    relativePath.startsWith(".husky/_/"),
  );
  const executable = runtime.filter(({ mode }) => (mode & 0o111) !== 0);
  const data = runtime.filter(
    ({ relativePath, mode }) =>
      (mode & 0o111) === 0 && relativePath !== ".husky/_/.gitignore",
  );
  assert.ok(
    executable.some(
      ({ relativePath }) => relativePath === ".husky/_/pre-commit",
    ),
  );
  assert.ok(
    executable.some(
      ({ relativePath }) => relativePath === ".husky/_/pre-merge-commit",
    ),
  );
  assert.ok(data.some(({ relativePath }) => relativePath === ".husky/_/h"));
  const body = readFileSync(hook, "utf8");
  assert.match(body, /Zedbee could not start/u);
  writeFileSync(
    hook,
    body.replace(
      "scan --hook-invocation",
      "scan --hook-invocation --format json --no-color --no-animations --no-service",
    ),
  );
  git(["add", "--all"]);
  git([
    "add",
    "--force",
    "--chmod=+x",
    "--",
    ...executable.map(({ relativePath }) => relativePath),
  ]);
  git([
    "add",
    "--force",
    "--",
    ...data.map(({ relativePath }) => relativePath),
  ]);
  git(["commit", "--no-gpg-sign", "-m", "Track worktree hook activation"]);
  const base = git(["rev-parse", "HEAD"]);
  git(["worktree", "add", "--detach", linked, base]);
  const linkedGit = (args, options) => git(args, { cwd: linked, ...options });
  try {
    const assertSetupBlocked = (args) => {
      const output = linkedGit(args, {
        expectedStatuses: [1],
        combinedOutput: true,
      });
      assert.match(output, /Zedbee could not start/u);
      assert.match(output, /web\/node_modules\/zedbee/u);
      assert.equal(linkedGit(["rev-parse", "HEAD"]), base);
    };
    assertSetupBlocked([
      "commit",
      "--allow-empty",
      "--no-gpg-sign",
      "-m",
      "Uninstalled commit",
    ]);
    writeFileSync(join(linked, "incoming.md"), "Incoming worktree change.\n");
    linkedGit(["add", "incoming.md"]);
    linkedGit([
      "commit",
      "--no-gpg-sign",
      "--no-verify",
      "-m",
      "Incoming change",
    ]);
    const incoming = linkedGit(["rev-parse", "HEAD"]);
    linkedGit(["checkout", "--detach", base]);
    assertSetupBlocked([
      "merge",
      "--no-ff",
      "--no-edit",
      "--no-gpg-sign",
      incoming,
    ]);
  } finally {
    // The blocked merge intentionally leaves an in-progress merge in this fixture.
    git(["worktree", "remove", "--force", linked]);
  }
}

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
      smokeConsumerUpgrade({
        root,
        version,
        archive,
        run,
        previous,
        iteration,
        cache,
      });
    } finally {
      rmSync(iteration, { recursive: true, force: true });
    }
  }
  return versions;
}

function smokeConsumerUpgrade({
  root,
  version,
  archive,
  run,
  previous,
  iteration,
  cache,
}) {
  const refreshScenario = previous === "0.1.0-beta.22" && archive !== undefined;
  const fixture = join(iteration, "fixture");
  const web = join(fixture, "web");
  const e2e = join(fixture, "e2e");
  const extension = join(fixture, "extension");
  for (const project of [web, e2e, extension])
    mkdirSync(project, { recursive: true });
  const npmFlags = [
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "--registry=https://registry.npmjs.org",
  ];
  const env = {
    ...process.env,
    npm_config_cache: cache,
    ZEDBEE_TELEMETRY_DISABLED: "1",
    HUSKY: "1",
  };
  const git = (args, options = {}) =>
    run("git", args, {
      cwd: fixture,
      env,
      label: args[0],
      ...options,
    }).trim();
  const npm = (cwd, args) =>
    run("npm", [...args, ...npmFlags], {
      cwd,
      env,
      label: "Consumer fixture installation",
    });
  const installed = join(web, "node_modules", "zedbee");
  const cli = join(installed, "dist", "cli.js");
  const cliRun = (args, expectedStatuses = [0]) =>
    run(process.execPath, [cli, ...args], {
      cwd: fixture,
      env,
      label: args[0],
      expectedStatuses,
    }).trim();

  git(["init", "--initial-branch=main"]);
  git(["config", "user.name", "Swarm Release Smoke"]);
  git(["config", "user.email", "swarm-release@example.invalid"]);
  writeFileSync(join(fixture, ".gitignore"), "node_modules/\n.husky/_/\n");
  for (const [name, directory, devDependencies] of [
    [
      "web",
      web,
      {
        husky: "9.1.7",
        zedbee: previous,
        ...(refreshScenario ? { prettier: "3.9.6" } : {}),
      },
    ],
    ["extension", extension, {}],
    ["e2e", e2e, { "@playwright/test": "1.58.2", "@types/node": "26.1.0" }],
  ]) {
    writeJson(join(directory, "package.json"), {
      name,
      private: true,
      devDependencies,
    });
    writeJson(join(directory, "tsconfig.json"), {
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        resolveJsonModule: true,
        baseUrl: ".",
        paths: { "@fixture/*": ["./*"] },
        strict: true,
      },
      include: ["*.ts"],
    });
    writeFileSync(join(directory, "value.ts"), "export const value = 1;\n");
    npm(directory, ["install"]);
  }
  const webManifest = join(web, "package.json");
  const webLock = join(web, "package-lock.json");
  assert.equal(
    readJson(webLock).packages["node_modules/zedbee"].integrity,
    previousReleases[previous],
  );
  assert.equal(readJson(join(installed, "package.json")).version, previous);
  mkdirSync(join(fixture, "docs"));
  const openApi = "docs/openapi.yaml";
  const dataPath = "docs/data.json";
  writeJson(join(fixture, dataPath), { value: 1 });
  writeFileSync(join(fixture, openApi), "openapi: 3.1.0\n");
  const e2eTest = join(e2e, "example.spec.ts");
  const goodTest =
    'import { expect, test } from "@playwright/test";\nimport { value } from "@fixture/value";\ntest("example", () => {\n  expect(value).toBe(1);\n});\n';
  writeFileSync(e2eTest, goodTest);
  if (refreshScenario) {
    mkdirSync(join(fixture, ".husky"), { recursive: true });
    writeFileSync(
      join(fixture, ".husky", "pre-commit"),
      ": # existing project command\n",
    );
    writeJson(join(web, ".prettierrc.json"), {});
  }
  cliRun([
    "init",
    ...(refreshScenario
      ? [
          "--formatting",
          "project",
          "--formatting-scope",
          "projects",
          "--trust",
          "prettier",
        ]
      : []),
    "--hook",
    "husky",
    "--workflow",
    "none",
    "--yes",
    "--format",
    "json",
  ]);
  const hook = join(fixture, ".husky", "pre-commit");
  const hookContents = readFileSync(hook, "utf8");
  assert.match(
    hookContents,
    /web\/node_modules\/zedbee\/dist\/cli\.js[^\n]*scan --hook-invocation/u,
  );
  // Keep the installed hook entry point and collect an assertable report.
  writeFileSync(
    hook,
    hookContents.replace(
      "scan --hook-invocation",
      "scan --hook-invocation --format json --no-color --no-animations --no-service",
    ),
  );
  run(process.execPath, [join(web, "node_modules", "husky", "bin.js")], {
    cwd: fixture,
    env,
    label: "Install the consumer Husky hook",
  });
  git(["add", "--all"]);
  git([
    "commit",
    "--no-gpg-sign",
    "--no-verify",
    "--message",
    "consumer on previous release",
  ]);

  if (archive === undefined) {
    writeFileSync(
      cli,
      // Like the real entry, export main and run only when started directly:
      // hook-startup.mjs in beta.24 and later imports this file.
      `import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { main } from ${JSON.stringify(pathToFileURL(join(root, "dist", "cli.js")).href)};
export { main };
if (realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)))
  process.exitCode = await main();
`,
    );
    // The build preflight runs before packing, against a representative
    // upgrade diff. The archive rehearsal below uses npm-generated files.
    const manifest = readJson(webManifest);
    const lock = readJson(webLock);
    manifest.devDependencies.zedbee = version;
    lock.packages[""].devDependencies.zedbee = version;
    lock.packages["node_modules/zedbee"].version = version;
    writeJson(webManifest, manifest);
    writeJson(webLock, lock);
  } else {
    const integrity = run(
      process.execPath,
      [
        fileURLToPath(
          new URL("./install-candidate-from-registry.mjs", import.meta.url),
        ),
        root,
        archive,
      ],
      {
        cwd: web,
        env,
        label: "Install the exact version from the fixture registry",
      },
    ).trim();
    assert.equal(readJson(join(installed, "package.json")).version, version);
    assert.equal(readJson(webManifest).devDependencies.zedbee, version);
    const lock = readJson(webLock);
    assert.equal(lock.packages[""].devDependencies.zedbee, version);
    assert.equal(lock.packages["node_modules/zedbee"].integrity, integrity);
  }

  function commit(paths, expected) {
    git(["add", "--", ...paths]);
    assert.deepEqual(
      git(["diff", "--cached", "--name-only"]).split("\n").sort(),
      [...paths].sort(),
    );
    const before = git(["rev-parse", "HEAD"]);
    const output = git(
      ["commit", "--no-gpg-sign", "--message", "upgrade smoke"],
      {
        expectedStatuses: [expected.error ? 1 : 0],
        combinedOutput: true,
      },
    );
    assert.ok(
      output.includes("{"),
      `Missing hook report from ${paths.join(", ")}.\n${output}`,
    );
    const report = JSON.parse(
      output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1),
    );
    assertUpgradeCommit(report, { ...expected, files: paths.length });
    assert.ok(
      report.checks.some(
        (check) => check.comparisonContext?.swarmVersion === version,
      ),
    );
    const after = git(["rev-parse", "HEAD"]);
    assert.equal(after === before, Boolean(expected.error));
  }

  commit(["web/package.json", "web/package-lock.json"], {
    workspace: "web",
    healthySibling: "e2e",
  });
  if (refreshScenario) {
    const doctor = () =>
      JSON.parse(cliRun(["doctor", "--format", "json"], [0, 2]));
    const formatting = doctor().diagnostics.find(
      ({ id }) => id === "project-prettier",
    );
    assert.equal(formatting?.status, "pass", JSON.stringify(formatting));
    // Refresh the real prior-release bodies, then verify the canonical layout
    // without the test-only JSON output flags.
    writeFileSync(hook, hookContents);
    const refreshOptions = [
      "init",
      "--hook",
      "husky",
      "--workflow",
      "none",
      "--format",
      "json",
    ];
    const refreshed = JSON.parse(cliRun([...refreshOptions, "--yes"]));
    assert.equal(refreshed.applied, true);
    const refreshedBody = readFileSync(hook, "utf8");
    assert.equal(
      (refreshedBody.match(/Zedbee could not start/gu) ?? []).length,
      1,
    );
    assert.match(refreshedBody, /existing project command/u);
    const mergeHook = join(fixture, ".husky", "pre-merge-commit");
    assert.equal(
      (readFileSync(mergeHook, "utf8").match(/Zedbee could not start/gu) ?? [])
        .length,
      1,
    );
    const preview = JSON.parse(cliRun(refreshOptions));
    assert.ok(
      preview.proposal.files.every(
        ({ relativePath, beforeHash, afterHash }) =>
          !relativePath.startsWith(".husky/") || beforeHash === afterHash,
      ),
      JSON.stringify(preview.proposal.files),
    );
    // Current hooks with an ignored Husky runtime are active here, but doctor
    // warns that fresh worktrees may lack the dispatcher.
    const hookState = doctor().diagnostics.find(
      ({ id }) => id === "hook-state",
    );
    assert.equal(hookState?.status, "warning", JSON.stringify(hookState));
    assert.match(
      hookState.message,
      /hook is active here, but its dispatcher runtime is not tracked/u,
    );
    git(["add", "--all"]);
    const refreshedScan = JSON.parse(
      cliRun(["scan", "--format", "json", "--no-service"]),
    );
    assert.equal(refreshedScan.outcome, "pass");
    assert.equal(refreshedScan.hookUpdate, undefined);
    assert.equal(git(["ls-files", "--", ".husky/_"]), "");
    writeFileSync(
      hook,
      refreshedBody.replace(
        "scan --hook-invocation",
        "scan --hook-invocation --format json --no-color --no-animations --no-service",
      ),
    );
    git(["add", "--all"]);
    git(["commit", "--no-gpg-sign", "-m", "Refresh existing hooks"]);
    const ordinaryLinked = join(iteration, "ordinary-linked-worktree");
    git(["worktree", "add", "--detach", ordinaryLinked, "HEAD"]);
    try {
      const linkedWeb = join(ordinaryLinked, "web");
      cpSync(join(web, "node_modules"), join(linkedWeb, "node_modules"), {
        recursive: true,
        verbatimSymlinks: true,
      });
      run(
        process.execPath,
        [join(linkedWeb, "node_modules", "husky", "bin.js")],
        {
          cwd: ordinaryLinked,
          env,
          label: "Activate ordinary Husky in a fresh worktree",
        },
      );
      writeFileSync(
        join(ordinaryLinked, "ordinary.md"),
        "Ordinary linked worktree.\n",
      );
      git(["add", "ordinary.md"], { cwd: ordinaryLinked });
      const output = git(
        ["commit", "--no-gpg-sign", "-m", "Ordinary linked worktree"],
        { cwd: ordinaryLinked, combinedOutput: true },
      );
      const report = JSON.parse(
        output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1),
      );
      assert.equal(report.outcome, "pass");
      assert.equal(
        git(["ls-files", "--", ".husky/_"], { cwd: ordinaryLinked }),
        "",
      );
    } finally {
      git(["worktree", "remove", "--force", ordinaryLinked]);
    }
  }
  if (refreshScenario) {
    const lintPath = "web/lint-example.ts";
    const lintSource = "const unused = 1;\nexport const answer = 2;\n";
    writeFileSync(join(fixture, lintPath), lintSource);
    git(["add", "--", lintPath]);
    const scan = (statuses) =>
      JSON.parse(
        cliRun(["scan", "--format", "json", "--no-service"], statuses),
      );
    const lintReport = scan([1]);
    assert.ok(
      lintReport.checks.some((check) =>
        check.findings.some(
          (finding) => finding.rule === "@typescript-eslint/no-unused-vars",
        ),
      ),
      JSON.stringify(lintReport.checks),
    );
    // Establish a baseline containing the lint debt in this disposable fixture.
    git([
      "commit",
      "--no-gpg-sign",
      "--no-verify",
      "-m",
      "Fixture with pre-existing lint debt",
    ]);
    writeFileSync(
      join(fixture, lintPath),
      lintSource.replace("answer = 2", "answer = 3"),
    );
    git(["add", "--", lintPath]);
    assert.equal(scan([0]).outcome, "pass");
    git([
      "commit",
      "--no-gpg-sign",
      "-m",
      "Unrelated edit to existing lint debt",
    ]);
  }
  const installation = join(e2e, "node_modules");
  const removedInstallation = join(iteration, "e2e-install");
  renameSync(installation, removedInstallation);
  writeFileSync(join(web, "value.ts"), "export const value = 2;\n");
  commit(["web/value.ts"], { workspace: "web", skipped: "e2e" });
  if (archive !== undefined && previous === linkedWorktreeScenario) {
    const jsPath = "web/added.js";
    writeFileSync(join(fixture, jsPath), "export const answer = 42;\n");
    git(["add", "--", jsPath]);
    const output = git(
      ["commit", "--no-gpg-sign", "-m", "Supervised JavaScript hook"],
      { combinedOutput: true },
    );
    const report = JSON.parse(
      output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1),
    );
    assert.equal(report.outcome, "pass");
    assert.ok(
      report.checks.some(
        (check) =>
          check.checkId === "lint" &&
          check.target === "web" &&
          check.status === "completed",
      ),
    );
  }
  mkdirSync(join(fixture, "api"));
  writeFileSync(
    join(fixture, "api", "pyproject.toml"),
    '[project]\nname = "fixture"\n',
  );
  writeFileSync(join(fixture, openApi), "openapi: 3.1.1\n");
  git(["add", "api/pyproject.toml", openApi]);
  const apiOutput = git(
    ["commit", "--no-gpg-sign", "-m", "API manifest and OpenAPI documentation"],
    { combinedOutput: true },
  );
  const apiReport = JSON.parse(
    apiOutput.slice(apiOutput.indexOf("{"), apiOutput.lastIndexOf("}") + 1),
  );
  assert.equal(apiReport.outcome, "pass");
  assert.equal(apiReport.changedFileCount, 2);
  for (const id of ["lint", "types"]) {
    const checks = apiReport.checks.filter((check) => check.checkId === id);
    assert.ok(
      checks.length > 0 && checks.every((check) => check.status === "skipped"),
    );
  }
  renameSync(removedInstallation, installation);
  // Rehearse a real committed range independently of the staged hook.
  git(["branch", "base-scan-smoke"]);
  writeJson(join(fixture, dataPath), { value: 2 });
  writeFileSync(join(web, "value.ts"), "export const value = 3;\n");
  commit([dataPath, "web/value.ts"], {
    workspace: "web",
    healthySibling: "e2e",
  });
  renameSync(installation, removedInstallation);
  try {
    const baseReport = JSON.parse(
      cliRun([
        "scan",
        "--base",
        "base-scan-smoke",
        "--format",
        "json",
        "--no-service",
      ]),
    );
    assert.equal(baseReport.mode, "base");
    assert.equal(baseReport.outcome, "pass");
    for (const id of ["lint", "types"]) {
      assert.ok(
        baseReport.checks.some(
          (check) =>
            check.checkId === id &&
            check.target === "e2e" &&
            check.status === "skipped",
        ),
      );
    }
  } finally {
    renameSync(removedInstallation, installation);
  }
  if (archive !== undefined && previous === linkedWorktreeScenario) {
    // The same JSON becomes a genuine compiler input through an import.
    const consumerPath = "e2e/data-consumer.ts";
    writeFileSync(
      join(fixture, consumerPath),
      'import data from "../docs/data.json";\nexport const selected = data.value;\n',
    );
    commit([consumerPath], { workspace: "e2e" });
    git(["branch", "base-scan-required"]);
    writeJson(join(fixture, dataPath), { value: 3 });
    commit([dataPath], { workspace: "e2e" });
    renameSync(installation, removedInstallation);
    try {
      const report = JSON.parse(
        cliRun(
          [
            "scan",
            "--base",
            "base-scan-required",
            "--format",
            "json",
            "--no-service",
          ],
          [2],
        ),
      );
      assert.equal(report.outcome, "incomplete");
      assert.ok(
        report.checks.some(
          (check) =>
            check.checkId === "types" &&
            check.target === "e2e" &&
            check.error?.code === "COMPARISON_INSTALLATION_UNAVAILABLE",
        ),
      );
    } finally {
      renameSync(removedInstallation, installation);
    }
    // Restore the stock previous hook before testing managed-hook migration.
    writeFileSync(hook, hookContents);
    smokeFreshLinkedWorktree({
      hook,
      linked: join(iteration, "fresh-linked-worktree"),
      git,
      cliRun,
    });
  }
  writeFileSync(e2eTest, goodTest.replace("toBe(1)", "toEqual(1)"));
  commit(["e2e/example.spec.ts"], { workspace: "e2e" });
  writeFileSync(e2eTest, goodTest + "export const broken: string = 1;\n");
  commit(["e2e/example.spec.ts"], { workspace: "e2e", error: true });
  if (previous === linkedWorktreeScenario) {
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
}
