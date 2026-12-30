import { readFileSync } from "node:fs";
import { configurationOverrideLine } from "../../../../src/features/check-catalog/domain/configuration-presentation.js";
import { describe, expect, it, onTestFinished } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import { createFilePolicyResolver } from "../../../../src/core/configuration/file-policy.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { GitClient } from "../../../../src/core/git/client.js";
import { readStagedChangeSet } from "../../../../src/core/git/read-change-set.js";
import { buildSnapshotPair } from "../../../../src/core/git/snapshot/build.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { loadConfig } from "../../../../src/core/configuration/load-config.js";
import { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import { lintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import {
  terminal,
  dependencies,
  formattingSettingLabels,
  configuredDependencies,
  configWithMutableLintRule,
} from "../domain/command-fixture.js";

describe("executeChecksCommand", () => {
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
                  "../../../../node_modules/@secretlint/core/package.json",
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
