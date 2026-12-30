import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readJson, writeJson } from "../../shared/json-file.mjs";
import {
  INSTALLED_PACKAGE,
  NPM_REGISTRY,
  PACKAGE_NAME,
} from "../../shared/package-identity.mjs";
import { reportingHook } from "./hook-report.mjs";
import { priorReleaseIntegrity } from "./prior-releases.mjs";

/** The oldest supported release also rehearses new linked worktrees. */
const LINKED_WORKTREE_RELEASE = "0.1.0-beta.15";
/** This release wrote the hook bodies that a later init must refresh. */
const HOOK_REFRESH_RELEASE = "0.1.0-beta.22";

export const OPENAPI_PATH = "docs/openapi.yaml";
export const DATA_PATH = "docs/data.json";
export const E2E_TEST_PATH = "e2e/example.spec.ts";
export const PASSING_E2E_TEST =
  'import { expect, test } from "@playwright/test";\nimport { value } from "@fixture/value";\ntest("example", () => {\n  expect(value).toBe(1);\n});\n';

const NPM_FLAGS = [
  "--ignore-scripts",
  "--no-audit",
  "--no-fund",
  `--registry=${NPM_REGISTRY}`,
];

/** Paths and commands for one consumer project; nothing is written yet. */
export function createConsumerFixture(options) {
  const { run, previous, archive, iteration } = options;
  const fixture = join(iteration, "fixture");
  const web = join(fixture, "web");
  const installed = join(web, INSTALLED_PACKAGE);
  const cli = join(installed, "dist", "cli.js");
  const env = {
    ...process.env,
    npm_config_cache: options.cache,
    ZEDBEE_TELEMETRY_DISABLED: "1",
    HUSKY: "1",
  };
  const inFixture = { cwd: fixture, env };
  const cliRun = (args, expectedStatuses = [0]) =>
    run(process.execPath, [cli, ...args], {
      ...inFixture,
      label: args[0],
      expectedStatuses,
    }).trim();
  return {
    ...options,
    fixture,
    web,
    e2e: join(fixture, "e2e"),
    extension: join(fixture, "extension"),
    installed,
    cli,
    env,
    hook: join(fixture, ".husky", "pre-commit"),
    rehearsesHookRefresh:
      previous === HOOK_REFRESH_RELEASE && archive !== undefined,
    rehearsesOldestRelease: previous === LINKED_WORKTREE_RELEASE,
    git: (args, overrides = {}) =>
      run("git", args, { ...inFixture, label: args[0], ...overrides }).trim(),
    npm: (cwd, args) =>
      run("npm", [...args, ...NPM_FLAGS], {
        cwd,
        env,
        label: "Consumer fixture installation",
      }),
    activateHusky: (project, cwd, label) =>
      run(
        process.execPath,
        [join(project, "node_modules", "husky", "bin.js")],
        { cwd, env, label },
      ),
    cliJson: (args, expectedStatuses) =>
      JSON.parse(cliRun(args, expectedStatuses)),
    cliRun,
  };
}

function writeWorkspace(directory, name, devDependencies) {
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
}

function installWorkspaces(consumer) {
  const { web, e2e, extension, previous } = consumer;
  for (const [name, directory, devDependencies] of [
    [
      "web",
      web,
      {
        husky: "9.1.7",
        [PACKAGE_NAME]: previous,
        ...(consumer.rehearsesHookRefresh ? { prettier: "3.9.6" } : {}),
      },
    ],
    ["extension", extension, {}],
    ["e2e", e2e, { "@playwright/test": "1.58.2", "@types/node": "26.1.0" }],
  ]) {
    writeWorkspace(directory, name, devDependencies);
    consumer.npm(directory, ["install"]);
  }
  assert.equal(
    readJson(join(web, "package-lock.json")).packages[INSTALLED_PACKAGE]
      .integrity,
    priorReleaseIntegrity(previous),
  );
  assert.equal(
    readJson(join(consumer.installed, "package.json")).version,
    previous,
  );
}

function writeProjectFiles({ fixture, web, hook, rehearsesHookRefresh }) {
  mkdirSync(join(fixture, "docs"));
  writeJson(join(fixture, DATA_PATH), { value: 1 });
  writeFileSync(join(fixture, OPENAPI_PATH), "openapi: 3.1.0\n");
  writeFileSync(join(fixture, E2E_TEST_PATH), PASSING_E2E_TEST);
  if (!rehearsesHookRefresh) return;
  mkdirSync(join(fixture, ".husky"), { recursive: true });
  writeFileSync(hook, ": # existing project command\n");
  writeJson(join(web, ".prettierrc.json"), {});
}

function initializePreviousRelease({ cliRun, rehearsesHookRefresh }) {
  cliRun([
    "init",
    ...(rehearsesHookRefresh
      ? [
          "--formatting",
          "project",
          "--formatting-scope",
          "projects",
          // The flag's name in that release.
          "--trust-project-prettier",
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
}

/** Build a three-workspace project that already uses the previous release. */
export function installFixture(consumer) {
  const { fixture, web, e2e, extension, git, hook } = consumer;
  for (const project of [web, e2e, extension])
    mkdirSync(project, { recursive: true });
  git(["init", "--initial-branch=main"]);
  git(["config", "user.name", "Swarm Release Smoke"]);
  git(["config", "user.email", "swarm-release@example.invalid"]);
  writeFileSync(join(fixture, ".gitignore"), "node_modules/\n.husky/_/\n");
  installWorkspaces(consumer);
  writeProjectFiles(consumer);
  initializePreviousRelease(consumer);
  consumer.stockHook = readFileSync(hook, "utf8");
  assert.match(
    consumer.stockHook,
    /web\/node_modules\/zedbee\/dist\/cli\.js[^\n]*scan --hook-invocation/u,
  );
  // Keep the installed hook entry point and collect an assertable report.
  writeFileSync(hook, reportingHook(consumer.stockHook));
  consumer.activateHusky(web, fixture, "Install the consumer Husky hook");
  git(["add", "--all"]);
  git([
    "commit",
    "--no-gpg-sign",
    "--no-verify",
    "--message",
    "consumer on previous release",
  ]);
}
