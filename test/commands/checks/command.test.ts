import type { CommandIO } from "../../../src/commands/shared/command-io.js";
import { readFileSync } from "node:fs";
import { configurationOverrideLine } from "../../../src/checks/contract/configuration-presentation.js";
import { chmod, mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { executeChecksCommand } from "../../../src/commands/checks/command.js";
import type { ChecksCommandDependencies } from "../../../src/commands/checks/contract.js";
import { CHECK_IDS } from "../../../src/configuration/schema.js";
import type { ResolvedConfig } from "../../../src/configuration/resolved-config.js";
import { createFilePolicyResolver } from "../../../src/configuration/file-policy.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import { createGitRepository } from "../../helpers/git-repository.js";
import { GitClient } from "../../../src/git/client.js";
import { readStagedChangeSet } from "../../../src/git/read-change-set.js";
import * as changeSetModule from "../../../src/git/read-change-set.js";
import { buildSnapshotPair } from "../../../src/git/snapshot/build.js";
import { SnapshotError } from "../../../src/git/snapshot/path.js";
import { SnapshotConstructionCleanupError } from "../../../src/git/snapshot/construction-error.js";
import * as snapshotModule from "../../../src/git/snapshot/build.js";
import {
  SNAPSHOT_PREFIX,
  validateSnapshotPath,
} from "../../../src/git/snapshot/path.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import * as inspectionModule from "../../../src/project/inspect-repository.js";
import { loadConfig } from "../../../src/configuration/load-config.js";
import { dispatchChecks } from "../../../src/checks/dispatch/dispatcher.js";
import { lintAdapter } from "../../../src/checks/eslint/lint-adapter.js";

function terminal(): CommandIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdout,
    stderr,
    stdinIsTTY: false,
    stdoutIsTTY: false,
    width: 80,
    env: {},
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
}

function stripAnsi(value: string): string {
  return value.replaceAll(/\u001b\[[0-9;]*m/gu, "");
}

const dependencies: ChecksCommandDependencies = {
  resolveRepositoryRoot: async () => "/repo",
  loadConfig: async () =>
    resolveConfig({
      schemaVersion: 2,
      profile: "thorough",
      checks: {
        formatting: { settings: { printWidth: 100 } },
        lint: { rules: { "no-console": "warn", eqeqeq: "error" } },
      },
      overrides: [
        {
          files: ["test/**"],
          checks: {
            formatting: { settings: { tabWidth: 4 } },
            lint: { rules: { "no-debugger": "error" } },
          },
        },
      ],
    }),
  inspectChecks: async () =>
    new Map(
      CHECK_IDS.map((id) => [
        id,
        {
          applicable: id !== "reactAccessibility",
          targets: id === "types" ? ["packages/api"] : ["."],
          executionClass:
            id === "vulnerabilities" ? "network" : "project-analysis",
        },
      ]),
    ),
};

const formattingSettingLabels = [
  "printWidth",
  "tabWidth",
  "useTabs",
  "semi",
  "singleQuote",
  "quoteProps",
  "jsxSingleQuote",
  "trailingComma",
  "bracketSpacing",
  "bracketSameLine",
  "arrowParens",
  "proseWrap",
  "endOfLine",
  "singleAttributePerLine",
] as const;

function configuredDependencies(
  config: ResolvedConfig,
): ChecksCommandDependencies {
  return {
    ...dependencies,
    loadConfig: async () => config,
    inspectChecks: async () =>
      new Map(
        CHECK_IDS.map((id) => [
          id,
          {
            applicable: true,
            targets: ["."],
            executionClass: "project-analysis",
          },
        ]),
      ),
  };
}

function configWithOverrides(
  overrides: ResolvedConfig["overrides"],
): ResolvedConfig {
  const base = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    ...base,
    overrides,
  };
}

function configWithMutableLintRule(
  repositoryRule: unknown[],
  overrideRule: unknown[],
): ResolvedConfig {
  const base = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    ...base,
    checks: {
      ...base.checks,
      lint: {
        ...base.checks.lint,
        rules: { "no-restricted-syntax": repositoryRule },
      },
    },
    overrides: [
      {
        files: ["test/**"],
        checks: {
          lint: {
            rules: { "no-alert": overrideRule },
          },
        },
        configurationOrigins: base.configurationOrigins,
      },
    ],
    configurationOrigins: {
      ...base.configurationOrigins,
      lint: {
        "rules.no-restricted-syntax": { kind: "repository" },
      },
    },
  } as unknown as ResolvedConfig;
}

function hasUnpairedSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

describe("executeChecksCommand", () => {
  it
    .runIf(process.platform !== "win32")
    .each(["textconv", "command", "fsmonitor"] as const)(
    "does not execute a configured Git %s helper",
    async (helper) => {
      const repository = await createGitRepository();
      await repository.write(
        "package.json",
        '{"name":"fixture","private":true}\n',
      );
      await repository.write(".gitattributes", "*.js diff=sentinel\n");
      await repository.write("src/value.js", "export const value = 1;\n");
      await repository.commitAll("baseline");
      await repository.write("src/value.js", "export const value = 2;\n");
      await repository.git(["add", "--", "src/value.js"]);
      const marker = join(repository.root, "GIT_HELPER_EXECUTED");
      const script = join(repository.root, "git-helper.sh");
      await repository.write(
        "git-helper.sh",
        `#!/bin/sh\nprintf executed > '${marker}'\n${helper === "textconv" ? 'cat "$1"\n' : ""}`,
      );
      await chmod(script, 0o755);
      await repository.git([
        "config",
        helper === "fsmonitor" ? "core.fsmonitor" : `diff.sentinel.${helper}`,
        script,
      ]);
      // Prove that this Git installation exercises the helper without Zedbee's policy.
      await repository.git(
        helper === "fsmonitor"
          ? ["ls-files", "--stage"]
          : ["diff", "--cached", "--ext-diff"],
      );
      await expect(realpath(marker)).resolves.toEqual(expect.any(String));
      await rm(marker);

      const result = await executeChecksCommand(
        { cwd: repository.root, format: "json", color: false },
        terminal(),
      );

      expect(result.exitCode).toBe(0);
      expect(result.checks.map(({ id }) => id)).toEqual(CHECK_IDS);
      expect(
        result.checks.find(({ id }) => id === "formatting")?.applicability,
      ).toBe("applicable");
      await expect(realpath(marker)).rejects.toThrow();
    },
  );

  it("keeps configuration and applicability on one captured index when staging changes", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value = 2;\n");
    await repository.git(["add", "--", "src/value.js"]);
    const originalRun = GitClient.prototype.run;
    let changedIndex = false;
    let selectedIndexPath: string | undefined;
    const read = vi
      .spyOn(GitClient.prototype, "run")
      .mockImplementation(async function (this: GitClient, args, options) {
        const output = await originalRun.call(this, args, options);
        if (
          !changedIndex &&
          args[0] === "ls-files" &&
          args.includes("--stage")
        ) {
          changedIndex = true;
          selectedIndexPath = this.selectedComparison?.indexPath;
          await repository.git(["reset", "HEAD", "--", "src/value.js"]);
        }
        return output;
      });
    onTestFinished(() => read.mockRestore());

    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      terminal(),
    );

    expect(changedIndex).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(
      result.checks.find(({ id }) => id === "formatting")?.applicability,
    ).toBe("applicable");
    expect(
      (await repository.git(["diff", "--cached", "--name-only"])).stdout,
    ).toBe("");
    expect(selectedIndexPath).toEqual(expect.any(String));
    await expect(realpath(selectedIndexPath!)).rejects.toThrow();
  });

  it("describes the indexed policy when the working configuration differs", async () => {
    const repository = await createGitRepository();
    const indexedConfig = {
      schemaVersion: 2,
      profile: "fast",
      checks: { formatting: "error" },
    } as const;
    await repository.write(
      "package.json",
      '{"name":"fixture","private":true}\n',
    );
    await repository.write("src/value.js", "export const value = 1;\n");
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify(indexedConfig)}\n`,
    );
    await repository.commitAll("baseline");
    await repository.write("src/value.js", "export const value=2\n");
    await repository.git(["add", "--", "src/value.js"]);
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        ...indexedConfig,
        checks: { formatting: "off" },
      })}\n`,
    );
    const io = terminal();

    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );

    expect(result.exitCode).toBe(0);
    expect(result.checks.find(({ id }) => id === "formatting")?.severity).toBe(
      "error",
    );
  });

  it.each([
    {
      name: "matching always override",
      sourcePath: "src/enabled.js",
      overridePattern: "src/enabled.js",
      expectedRuns: 1,
      expectedApplicability: "applicable",
      expectedTargets: ["."],
    },
    {
      name: "unmatched always override",
      sourcePath: "src/value.js",
      overridePattern: "private/enabled.js",
      expectedRuns: 0,
      expectedApplicability: "not-applicable",
      expectedTargets: [],
    },
  ] as const)(
    "agrees with dispatch for an $name without staged files",
    async ({
      sourcePath,
      overridePattern,
      expectedRuns,
      expectedApplicability,
      expectedTargets,
    }) => {
      const repository = await createGitRepository();
      await repository.write("package.json", '{"name":"fixture"}\n');
      await repository.write(sourcePath, "export const enabled = true;\n");
      await repository.write(
        ".zedbeerc.jsonc",
        `${JSON.stringify({
          schemaVersion: 2,
          profile: "recommended",
          checks: { lint: "off" },
          overrides: [
            {
              files: [overridePattern],
              checks: { lint: { severity: "error", when: "always" } },
            },
          ],
        })}\n`,
      );
      await repository.commitAll("fixture");

      const io = terminal();
      const described = await executeChecksCommand(
        { cwd: repository.root, format: "json", color: false },
        io,
      );

      const git = new GitClient(repository.root);
      const changeSet = await readStagedChangeSet(git);
      const snapshots = await buildSnapshotPair(repository.root, git);
      onTestFinished(snapshots.cleanup);
      const [baselineInspection, targetInspection, config] = await Promise.all([
        inspectRepository(snapshots.baselineDir),
        inspectRepository(snapshots.targetDir),
        loadConfig(repository.root),
      ]);
      let dispatchedRuns = 0;
      const executions = await dispatchChecks(
        [
          {
            ...lintAdapter,
            collect: async (context) => {
              dispatchedRuns += 1;
              return {
                checkId: "lint",
                target: context.target,
                baselineObservations: [],
                targetObservations: [],
              };
            },
          },
        ],
        {
          repositoryRoot: repository.root,
          changeSet,
          config,
          snapshots,
          baselineInspection,
          targetInspection,
          signal: new AbortController().signal,
          policyForFile: createFilePolicyResolver(config, changeSet),
        },
      );
      const lint = described.checks.find(({ id }) => id === "lint");

      expect(dispatchedRuns).toBe(expectedRuns);
      expect(executions.map(({ result }) => result.status)).toEqual([
        expectedRuns > 0 ? "completed" : "skipped",
      ]);
      expect(lint?.applicability).toBe(expectedApplicability);
      expect(lint?.targets).toEqual(expectedTargets);
      expect(io.stdout.join("")).not.toMatch(/\u001B\[[0-9;]*m/u);
    },
  );

  it.each([false, true])(
    "describes unowned sources with covered targets: %s",
    async (mixed) => {
      const repository = await createGitRepository("zedbee-checks-uncovered-");
      await repository.write("pkg/package.json", '{"name":"pkg"}');
      await repository.write("tools/orphan.js", "export const orphan = 1;\n");
      if (mixed)
        await repository.write("pkg/covered.js", "export const covered = 1;\n");
      await repository.git(["add", "--all"]);
      const io = terminal();
      const result = await executeChecksCommand(
        { cwd: repository.root, format: "json", color: false },
        io,
      );
      expect(result.checks.find((check) => check.id === "lint")).toMatchObject({
        applicability: mixed ? "applicable" : "not-applicable",
        targets: mixed ? ["pkg"] : [],
        unownedPaths: ["tools/orphan.js"],
        reason: "Changed sources without a project owner will be skipped.",
      });
    },
  );

  it("explains blocking uncovered TypeScript alongside skipped standalone JavaScript", async () => {
    const repository = await createGitRepository("zedbee-checks-strict-");
    await repository.write("pkg/package.json", '{"name":"pkg"}');
    await repository.write("tools/orphan.js", "export const orphan = 1;\n");
    await repository.write(
      "tools/uncovered.ts",
      "export const uncovered = 1;\n",
    );
    await repository.git(["add", "--all"]);
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      terminal(),
    );
    expect(result.checks.find((check) => check.id === "lint")).toMatchObject({
      applicability: "incomplete",
      uncoveredPaths: ["tools/uncovered.ts"],
      unownedPaths: ["tools/orphan.js"],
      reason:
        "Changed sources without a discovered project owner require inspection.",
    });
  });

  it("renders the Checks dashboard in a wide interactive terminal", async () => {
    const io = {
      ...terminal(),
      stdoutIsTTY: true,
      width: 100,
    };
    const renders: unknown[] = [];

    const result = await executeChecksCommand(
      { cwd: "/repo", format: "auto", color: true },
      io,
      {
        ...dependencies,
        renderDashboard: async (checks, options) => {
          renders.push({ checks, options });
        },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(io.stdout).toEqual([]);
    expect(renders).toEqual([
      {
        checks: result.checks,
        options: { width: 100, color: true },
      },
    ]);
  });

  it.each([
    ["narrow terminal", true, 79, {}, true],
    ["redirected output", false, 120, {}, false],
    ["dumb terminal", true, 120, { TERM: "dumb" }, false],
    ["CI pseudo-terminal", true, 120, { CI: "true" }, false],
  ] as const)(
    "uses linear text for a %s",
    async (_name, tty, width, env, expectsColor) => {
      const io = { ...terminal(), stdoutIsTTY: tty, width, env };
      await executeChecksCommand(
        { cwd: "/repo", format: "auto", color: true },
        io,
        dependencies,
      );

      expect(stripAnsi(io.stdout.join(""))).toContain(
        "formatting\n  Checks staged formatting.\n  Limitation:",
      );
      expect(/\u001B\[[0-9;]*m/u.test(io.stdout.join(""))).toBe(expectsColor);
    },
  );

  it("lets explicit text force the plain view and NO_COLOR disable dashboard color", async () => {
    const plain = { ...terminal(), stdoutIsTTY: true, width: 120 };
    await executeChecksCommand(
      { cwd: "/repo", format: "text", color: true },
      plain,
      dependencies,
    );
    expect(stripAnsi(plain.stdout.join(""))).toContain(
      "formatting\n  Checks staged formatting.\n  Limitation:",
    );
    expect(plain.stdout.join("")).toMatch(/\u001B\[[0-9;]*m/u);

    const noColor = {
      ...terminal(),
      stdoutIsTTY: true,
      width: 120,
      env: { NO_COLOR: "1" },
    };
    const renders: unknown[] = [];
    await executeChecksCommand(
      { cwd: "/repo", format: "auto", color: true },
      noColor,
      {
        ...dependencies,
        renderDashboard: async (_checks, options) => {
          renders.push(options);
        },
      },
    );
    expect(renders).toEqual([{ width: 120, color: false }]);
  });

  it("explains each narrow check before listing its limitation and settings", async () => {
    const io = { ...terminal(), stdoutIsTTY: true, width: 79 };

    await executeChecksCommand(
      { cwd: "/repo", format: "auto", color: true },
      io,
      dependencies,
    );

    const output = stripAnsi(io.stdout.join(""));
    const formatting = output.slice(
      output.indexOf("formatting"),
      output.indexOf("\n\nlint"),
    );
    const lines = formatting.split("\n");

    expect(lines[0]).toBe("formatting");
    expect(lines[1]).toBe("  Checks staged formatting.");
    expect(lines[2]).toBe(
      "  Limitation: Reports formatting differences; scans do not modify files.",
    );
    expect(lines[3]).toContain("[error/relevant] applicable");
    expect(formatting.indexOf("Limitation:")).toBeLessThan(
      formatting.indexOf("printWidth:"),
    );
  });

  it("returns every check in canonical order with complete machine-readable metadata", async () => {
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: true },
      io,
      dependencies,
    );

    expect(result.exitCode).toBe(0);
    expect(result.checks.map(({ id }) => id)).toEqual(CHECK_IDS);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "types",
          description: expect.any(String),
          severity: "error",
          timing: "relevant",
          applicability: "applicable",
          targets: ["packages/api"],
          executionClass: "project-analysis",
          network: "none",
          engine: expect.objectContaining({
            name: "TypeScript",
            version: "6.0.3",
            license: "Apache-2.0",
          }),
          limitation: expect.any(String),
        }),
        expect.objectContaining({
          id: "secrets",
          engine: expect.objectContaining({
            name: "Secretlint",
            version: JSON.parse(
              readFileSync(
                new URL(
                  "../../../node_modules/@secretlint/core/package.json",
                  import.meta.url,
                ),
                "utf8",
              ),
            ).version,
            license: "MIT",
          }),
        }),
        expect.objectContaining({
          id: "duplication",
          engine: expect.objectContaining({
            name: "jscpd",
            version: "5.4.2",
            license: "MIT",
          }),
        }),
        expect.objectContaining({
          id: "reactCorrectness",
          limitation:
            "Calibrates from staged React dependency data and falls back to managed React 19.2 settings.",
        }),
        expect.objectContaining({
          id: "vulnerabilities",
          executionClass: "network",
          network: "online-package-metadata-only",
          engine: expect.objectContaining({
            name: "Zedbee OSV API client",
            version: "v1",
            license: "PolyForm-Small-Business-1.0.0",
          }),
        }),
      ]),
    );
    const formatting = result.checks.find(({ id }) => id === "formatting");
    expect(formatting?.configuration).toMatchObject({
      customized: true,
      values: {
        "settings.printWidth": {
          value: 100,
          source: "repository",
          customized: true,
        },
        "settings.tabWidth": {
          value: 2,
          source: "profile",
          customized: false,
        },
      },
      overrides: [
        {
          files: ["test/**"],
          values: {
            "settings.tabWidth": 4,
          },
        },
      ],
    });
    expect(Object.keys(formatting?.configuration.values ?? {})).toEqual([
      "engine",
      ...formattingSettingLabels.map((label) => `settings.${label}`),
    ]);
    expect(formatting?.automaticFix).toBe("zedbee fix formatting");
    const lint = result.checks.find(({ id }) => id === "lint");
    expect(Object.keys(lint?.configuration.values ?? {})).toEqual([
      "engine",
      "rules.eqeqeq",
      "rules.no-console",
      "typeInformation",
    ]);
    expect(lint?.configuration.overrides).toEqual([
      {
        files: ["test/**"],
        values: {
          "rules.no-debugger": "error",
        },
      },
    ]);
    const duplication = result.checks.find(({ id }) => id === "duplication");
    expect(duplication?.configuration).toMatchObject({
      customized: false,
      values: {
        "settings.minLines": {
          value: 5,
          source: "profile",
          customized: false,
        },
        threshold: {
          value: 5,
          source: "profile",
          customized: false,
        },
      },
      overrides: [],
    });
    expect(JSON.parse(io.stdout.join(""))).toEqual({
      schemaVersion: 2,
      command: "checks",
      ...result,
    });
    expect(io.stderr).toEqual([]);
  });

  it("keeps exact override patterns in JSON but escapes and bounds terminal previews", async () => {
    const hostilePatterns = [
      "src/\u001b[31mred/**",
      "docs/line\nbreak/**",
      "ui/\u202ereversed/**",
      `long/${"segment-".repeat(80)}/**`,
      "extra/a/**",
      "extra/b/**",
      "extra/c/**",
    ];
    const config = configWithOverrides([
      {
        files: hostilePatterns,
        checks: { formatting: { settings: { tabWidth: 4 } } },
        configurationOrigins: resolveConfig({
          schemaVersion: 2,
          profile: "thorough",
        }).configurationOrigins,
      },
    ]);

    const json = terminal();
    const jsonResult = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: false },
      json,
      configuredDependencies(config),
    );
    const formatting = jsonResult.checks.find(({ id }) => id === "formatting");
    expect(formatting?.configuration.overrides[0]?.files).toEqual(
      hostilePatterns,
    );
    expect(
      JSON.parse(json.stdout.join("")).checks.find(
        ({ id }: { id: string }) => id === "formatting",
      ).configuration.overrides[0].files,
    ).toEqual(hostilePatterns);

    const text = terminal();
    await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      text,
      configuredDependencies(config),
    );
    const output = text.stdout.join("");
    expect(output).toContain(
      "Override src/\\u001b[31mred/**, docs/line\\u000abreak/**, ui/\\u202ereversed/**",
    );
    expect(output).toContain("[truncated]");
    expect(output).toContain("(+4 patterns)");
    expect(output).toContain("settings.tabWidth: 4");
    expect(output).not.toContain("\u001b[31m");
    expect(output).not.toContain("line\nbreak/**");
    expect(output).not.toContain("\u202e");
    expect(output).not.toContain(hostilePatterns[3]);
    expect(output).not.toMatch(/\u001b\[[0-9;]*m/u);
  });

  it("keeps non-formatting configuration values alphabetized in JSON and text", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "thorough",
      checks: {
        duplication: { threshold: 6, settings: { minLines: 8 } },
      },
    });
    const json = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: false },
      json,
      configuredDependencies(config),
    );
    const duplication = result.checks.find(({ id }) => id === "duplication");

    expect(Object.keys(duplication?.configuration.values ?? {})).toEqual([
      "settings.minLines",
      "settings.minTokens",
      "settings.mode",
      "threshold",
    ]);
    expect(duplication?.configuration.values).toMatchObject({
      "settings.minLines": { value: 8, source: "repository" },
      threshold: { value: 6, source: "repository" },
    });
    expect(
      Object.keys(
        JSON.parse(json.stdout.join("")).checks.find(
          ({ id }: { id: string }) => id === "duplication",
        ).configuration.values,
      ),
    ).toEqual([
      "settings.minLines",
      "settings.minTokens",
      "settings.mode",
      "threshold",
    ]);

    const text = terminal();
    await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      text,
      configuredDependencies(config),
    );
    const output = text.stdout.join("");
    const duplicationOutput = output.slice(
      output.indexOf("duplication\n"),
      output.indexOf("dependencyArchitecture\n"),
    );
    expect(duplicationOutput).toContain("settings.minLines: 8 (repository)");
    expect(duplicationOutput).toContain("threshold: 6 (repository)");
    expect(duplicationOutput.indexOf("settings.minLines:")).toBeLessThan(
      duplicationOutput.indexOf("threshold:"),
    );
  });

  it("describes a nested project engine under a managed root", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { engine: "managed" } },
      overrides: [
        {
          files: ["packages/app/**"],
          checks: { formatting: { engine: "project" } },
        },
      ],
    });

    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      io,
      {
        ...configuredDependencies(config),
        discoverProjectPrettier: async () => [
          {
            projectRoot: "packages/app",
            status: "available",
            version: "3.9.6",
            executableConfig: false,
            configPaths: ["packages/app/.prettierrc.json"],
          },
        ],
      },
    );

    expect(result.checks.find(({ id }) => id === "formatting")).toMatchObject({
      engine: {
        name: "Mixed Prettier engines",
        version: "2 configurations",
        license: "mixed",
      },
      effectiveEngines: [
        {
          kind: "managed",
          projectRoot: ".",
          name: "Prettier",
          version: "3.9.6",
          license: "MIT",
        },
        {
          kind: "project",
          projectRoot: "packages/app",
          name: "Project Prettier",
          version: "3.9.6",
          license: "project-installed",
        },
      ],
      limitation:
        "Uses the project's installed Prettier, native configuration, and plugins under explicit trust.",
    });
  });

  it("reports every effective formatting engine in a mixed-project repository", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { engine: "managed" } },
      overrides: [
        {
          files: ["packages/app/**"],
          checks: { formatting: { engine: "project" } },
        },
        {
          files: ["packages/docs/**"],
          checks: { formatting: { engine: "project" } },
        },
      ],
    });

    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      io,
      {
        ...configuredDependencies(config),
        discoverProjectPrettier: async () => [
          {
            projectRoot: "packages/app",
            status: "available",
            version: "3.9.6",
            executableConfig: false,
            configPaths: ["packages/app/.prettierrc.json"],
          },
          {
            projectRoot: "packages/docs",
            status: "available",
            version: "3.0.3",
            executableConfig: false,
            configPaths: ["packages/docs/.prettierrc.json"],
          },
        ],
      },
    );

    const formatting = result.checks.find(({ id }) => id === "formatting") as
      | ((typeof result.checks)[number] & {
          readonly effectiveEngines: readonly unknown[];
        })
      | undefined;
    expect(formatting?.engine).toEqual({
      name: "Mixed Prettier engines",
      version: "3 configurations",
      license: "mixed",
    });
    expect(formatting?.effectiveEngines).toEqual([
      {
        kind: "managed",
        projectRoot: ".",
        name: "Prettier",
        version: "3.9.6",
        license: "MIT",
      },
      {
        kind: "project",
        projectRoot: "packages/app",
        name: "Project Prettier",
        version: "3.9.6",
        license: "project-installed",
      },
      {
        kind: "project",
        projectRoot: "packages/docs",
        name: "Project Prettier",
        version: "3.0.3",
        license: "project-installed",
      },
    ]);
    expect(io.stdout.join("")).toContain(
      "Engine scope packages/app: Project Prettier 3.9.6",
    );
    expect(io.stdout.join("")).toContain(
      "Engine scope packages/docs: Project Prettier 3.0.3",
    );
  });

  it("detaches and deep-freezes nested configuration values in descriptions", async () => {
    const repositoryOption = {
      selector: "CallExpression",
      options: { allow: ["warn"] },
    };
    const overrideOption = {
      selector: "Identifier",
      options: { allow: ["error"] },
    };
    const repositoryRule = ["warn", repositoryOption];
    const overrideRule = ["error", overrideOption];
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: false },
      terminal(),
      configuredDependencies(
        configWithMutableLintRule(repositoryRule, overrideRule),
      ),
    );
    const lint = result.checks.find(({ id }) => id === "lint")!;
    const describedRule = lint.configuration.values[
      "rules.no-restricted-syntax"
    ]!.value as readonly [
      string,
      { selector: string; options: { allow: string[] } },
    ];
    const describedOverrideRule = lint.configuration.overrides[0]!.values[
      "rules.no-alert"
    ] as readonly [string, { selector: string; options: { allow: string[] } }];

    repositoryRule[0] = "off";
    repositoryOption.selector = "Mutated";
    repositoryOption.options.allow.push("confirm");
    overrideRule[0] = "off";
    overrideOption.selector = "MutatedOverride";
    overrideOption.options.allow.push("prompt");

    expect(describedRule).toEqual([
      "warn",
      { selector: "CallExpression", options: { allow: ["warn"] } },
    ]);
    expect(describedOverrideRule).toEqual([
      "error",
      { selector: "Identifier", options: { allow: ["error"] } },
    ]);
    expect(Object.isFrozen(describedRule)).toBe(true);
    expect(Object.isFrozen(describedRule[1])).toBe(true);
    expect(Object.isFrozen(describedRule[1].options)).toBe(true);
    expect(Object.isFrozen(describedRule[1].options.allow)).toBe(true);
    expect(Object.isFrozen(describedOverrideRule)).toBe(true);
    expect(Object.isFrozen(describedOverrideRule[1])).toBe(true);
    expect(() => {
      (describedRule as unknown as string[])[0] = "off";
    }).toThrow(TypeError);
  });

  it("uses code-point-safe bounded terminal value previews with explicit truncation markers", async () => {
    const longText = `${"😀".repeat(140)}\u001b[31m${"tail".repeat(80)}`;
    const config = configWithMutableLintRule(
      [
        "warn",
        {
          selector: longText,
          values: Array.from({ length: 80 }, (_, index) => ({
            index,
            label: `entry-${index}`,
          })),
        },
      ],
      ["error", { selector: "Identifier" }],
    );

    const io = terminal();
    await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      io,
      configuredDependencies(config),
    );

    const output = io.stdout.join("");
    expect(output).toContain("rules.no-restricted-syntax:");
    expect(output).toContain("[truncated]");
    expect(output).toContain("\\u001b");
    expect(output).not.toContain("\u001b[31m");
    expect(hasUnpairedSurrogate(output)).toBe(false);
  });

  it("uses the interactive color hierarchy and separates checks in a narrow TTY", async () => {
    const first = terminal();
    const second = terminal();
    Object.assign(first, { stdoutIsTTY: true, width: 79 });
    Object.assign(second, { stdoutIsTTY: true, width: 79 });
    await executeChecksCommand(
      { cwd: "/repo", format: "auto", color: true },
      first,
      {
        ...dependencies,
        inspectChecks: async () =>
          new Map(
            CHECK_IDS.map((id) => [
              id,
              {
                applicable: id !== "types",
                targets: id === "types" ? [] : ["."],
                executionClass: "project-analysis" as const,
                ...(id === "types"
                  ? { reason: "No supported staged TypeScript source files" }
                  : {}),
              },
            ]),
          ),
      },
    );
    await executeChecksCommand(
      { cwd: "/repo", format: "auto", color: true },
      second,
      {
        ...dependencies,
        inspectChecks: async () =>
          new Map(
            CHECK_IDS.map((id) => [
              id,
              {
                applicable: id !== "types",
                targets: id === "types" ? [] : ["."],
                executionClass: "project-analysis" as const,
                ...(id === "types"
                  ? { reason: "No supported staged TypeScript source files" }
                  : {}),
              },
            ]),
          ),
      },
    );
    expect(first.stdout).toEqual(second.stdout);
    expect(first.stdout.join("")).toContain("\u001b[38;5;231mformatting");
    expect(first.stdout.join("")).toContain(
      "\u001b[38;5;145m  Checks staged formatting.",
    );
    expect(first.stdout.join("")).toContain(
      "\u001b[38;5;221m  Reason: No supported staged TypeScript source files",
    );
    expect(first.stdout.join("")).toContain(
      "Automatic fix: zedbee fix formatting\u001b[39m\n\n\u001b[38;5;231mlint",
    );
    expect(first.stdout.join("")).toContain(
      "Configuration: 14 profile values, 1 repository value",
    );
    const output = first.stdout.join("");
    const settingPositions = formattingSettingLabels.map((label) =>
      output.indexOf(`${label}:`),
    );
    expect(settingPositions.every((position) => position >= 0)).toBe(true);
    expect(settingPositions).toEqual(
      [...settingPositions].sort((a, b) => a - b),
    );
    expect(output).toContain("printWidth: 100 (repository) (customized)");
    expect(output).toContain("tabWidth: 2 (profile)");
    expect(output).not.toContain("settings.printWidth");
    expect(first.stdout.join("")).toContain(
      "Override test/**: settings.tabWidth: 4",
    );
    expect(output).toContain("Automatic fix: zedbee fix formatting");

    const redirected = terminal();
    await executeChecksCommand(
      { cwd: "/repo", format: "text", color: true },
      redirected,
      dependencies,
    );
    expect(redirected.stdout.join("")).not.toMatch(/\u001B\[[0-9;]*m/u);

    const failed = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: true },
      failed,
      {
        ...dependencies,
        inspectChecks: async () => {
          throw new Error("/private/tmp/secret");
        },
      },
    );
    expect(result).toEqual({ exitCode: 2, checks: [] });
    expect(failed.stderr).toEqual([
      "Zedbee could not describe the configured checks.\n",
    ]);
    expect(JSON.stringify(failed)).not.toContain("/private/tmp/secret");
  });
});

it("shows override exceptions without implying excluded files are unchecked", () => {
  expect(
    configurationOverrideLine(["src/**"], { "settings.tabWidth": 4 }, [
      "src/generated/**",
    ]),
  ).toBe("Override src/** except src/generated/**: settings.tabWidth: 4");
});

it("lists default check metadata when optional accessibility mappings are unset", async () => {
  const io = terminal();
  const result = await executeChecksCommand(
    { cwd: "/repo", format: "json", color: false },
    io,
    configuredDependencies(resolveConfig(undefined)),
  );
  expect(result.exitCode, io.stderr.join("")).toBe(0);
  expect(
    result.checks.find((check) => check.id === "reactAccessibility")
      ?.configuration.values,
  ).toEqual({});
});

it("describes project lint ownership instead of claiming project config is never loaded", async () => {
  const io = terminal();
  const config = resolveConfig({
    schemaVersion: 2,
    checks: { lint: { engine: "project" } },
  });
  const result = await executeChecksCommand(
    { cwd: "/repo", format: "json", color: false },
    io,
    configuredDependencies(config),
  );
  expect(result.exitCode).toBe(0);
  expect(
    result.checks.find((check) => check.id === "lint")?.limitation,
  ).toContain("project ESLint");
  expect(
    result.checks.find((check) => check.id === "lint")?.limitation,
  ).not.toContain("never loads");
});

it("describes lint type information in profile, repository and file scopes", async () => {
  for (const explicit of [false, true]) {
    const config = resolveConfig(
      explicit
        ? {
            schemaVersion: 2,
            checks: { lint: { typeInformation: "when-available" } },
            overrides: [
              {
                files: ["legacy/**"],
                checks: { lint: { typeInformation: "required" } },
              },
            ],
          }
        : undefined,
    );
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: false },
      terminal(),
      configuredDependencies(config),
    );
    const description = result.checks.find(
      ({ id }) => id === "lint",
    )!.configuration;
    expect(description.values.typeInformation).toEqual({
      value: config.checks.lint.typeInformation,
      source: explicit ? "repository" : "profile",
      customized: explicit,
    });
    expect(config.configurationOrigins.lint.typeInformation?.kind).toBe(
      explicit ? "repository" : "profile",
    );
    if (explicit)
      expect(description.overrides[0]?.values).toEqual({
        typeInformation: "required",
      });
  }
});

it("preserves complete check descriptions when a static render fails", async () => {
  const io = { ...terminal(), stdoutIsTTY: true };
  const result = await executeChecksCommand(
    { cwd: "/repo", format: "auto", color: false },
    io,
    {
      ...dependencies,
      renderDashboard: async () => {
        throw new Error("render");
      },
    },
  );
  expect(result.exitCode).toBe(0);
  expect(io.stdout).toHaveLength(1);
  for (const id of CHECK_IDS) expect(io.stdout[0]).toContain(id);
});

it.each(["empty", "failed"] as const)(
  "distinguishes %s project Prettier discovery",
  async (kind) => {
    const deps = configuredDependencies(
      resolveConfig({
        schemaVersion: 2,
        checks: { formatting: { engine: "project" } },
      }),
    );
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: false },
      terminal(),
      {
        ...deps,
        discoverProjectPrettier: async () => {
          if (kind === "failed") throw new Error("fixture failure");
          return [];
        },
      },
    );
    const engine = result.checks.find(
      (check) => check.id === "formatting",
    )!.engine;
    expect(engine.version).toMatch(
      kind === "failed" ? /^unavailable$/u : /^missing$/u,
    );
  },
);

it("reports selected formatting owners rather than untracked or managed-only sibling manifests", async () => {
  const repo = await createGitRepository();
  await repo.write(
    "package.json",
    '{"name":"fixture","workspaces":["packages/*"]}',
  );
  await repo.write(
    "packages/app/package.json",
    '{"name":"app","devDependencies":{"prettier":"^3.0.0"}}',
  );
  await repo.write(
    "packages/managed/package.json",
    '{"name":"managed","devDependencies":{"prettier":"^3.0.0"}}',
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      overrides: [
        {
          files: ["packages/app/**"],
          checks: { formatting: { engine: "project" } },
        },
      ],
    }),
  );
  await repo.git(["add", "--all"]);
  await repo.write("packages/app/package.json", '{"name":"app"}');
  // Installation metadata can be read locally, but the declaration's range
  // must still come from the staged manifest that selected this owner.
  await repo.write(
    "packages/app/node_modules/prettier/package.json",
    '{"version":"3.9.6"}',
  );
  await repo.write(
    "packages/app/node_modules/prettier/index.mjs",
    "export {};",
  );
  await repo.write(
    "packages/untracked/package.json",
    '{"name":"untracked","devDependencies":{"prettier":"^3.0.0"}}',
  );
  const result = await executeChecksCommand(
    { cwd: repo.root, format: "json", color: false },
    terminal(),
  );
  expect(result.exitCode).toBe(0);
  expect(
    result.checks.find(({ id }) => id === "formatting")?.effectiveEngines,
  ).toEqual([
    expect.objectContaining({ kind: "managed", projectRoot: "." }),
    expect.objectContaining({
      kind: "project",
      projectRoot: "packages/app",
      version: "3.9.6",
    }),
  ]);
});

describe("checks command snapshot error reporting", () => {
  it("does not construct snapshots when change-set selection fails", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const read = vi
      .spyOn(changeSetModule, "readStagedChangeSet")
      .mockRejectedValueOnce(new Error("Read failed"));
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockRejectedValue(new Error("Snapshot should not be started"));
    onTestFinished(() => {
      read.mockRestore();
      build.mockRestore();
    });
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(build).not.toHaveBeenCalled();
  });

  it("reports an individual construction failure", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockRejectedValueOnce(
        new SnapshotError(
          "SNAPSHOT_CONSTRUCTION_FAILED",
          "Construction failed.",
        ),
      );
    onTestFinished(() => build.mockRestore());
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(io.stderr.join("")).toContain("SNAPSHOT_CONSTRUCTION_FAILED");
    expect(io.stderr.join("")).not.toContain("cleanup");
  });

  it("retains inspection and cleanup diagnoses when both fail", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const originalBuild = snapshotModule.buildSnapshotPair;
    const inspection = vi
      .spyOn(inspectionModule, "inspectRepository")
      .mockRejectedValue(new Error("Synthetic inspection failure"));
    onTestFinished(() => inspection.mockRestore());
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockImplementationOnce(async (...args) => {
        const pair = await originalBuild(...args);
        onTestFinished(pair.cleanup);
        return {
          ...pair,
          cleanup: async () => {
            throw new Error("Synthetic cleanup failure");
          },
        };
      });
    onTestFinished(() => build.mockRestore());
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(io.stderr.join("")).toContain(
      "could not inspect the staged snapshot",
    );
    expect(io.stderr.join("")).toContain(
      "could not remove its temporary snapshot",
    );
    expect(io.stderr.join("")).toContain("Retained snapshot");
  });

  it("reports a retained temporary tree when construction and cleanup fail", async () => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}\n');
    await repository.commitAll("fixture");
    const retained = await mkdtemp(join(tmpdir(), SNAPSHOT_PREFIX));
    onTestFinished(() => rm(retained, { recursive: true, force: true }));
    const temporaryPath = await validateSnapshotPath(retained);
    const build = vi
      .spyOn(snapshotModule, "buildSnapshotPair")
      .mockRejectedValueOnce(
        new SnapshotConstructionCleanupError(
          new SnapshotError(
            "SNAPSHOT_CONSTRUCTION_FAILED",
            "Could not construct snapshots.",
          ),
          temporaryPath,
        ),
      );
    onTestFinished(() => build.mockRestore());
    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: repository.root, format: "json", color: false },
      io,
    );
    expect(result.exitCode).toBe(2);
    expect(io.stderr.join("")).toContain("snapshot construction and cleanup");
    expect(io.stderr.join("")).toContain(temporaryPath);
  });
});
