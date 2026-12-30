import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../../src/configuration/load-config.js";
import {
  loadConfigFromCommit,
  loadConfigFromIndex,
} from "../../src/configuration/git-config.js";
import { GitClient } from "../../src/git/client.js";
import { createGitRepository } from "../helpers/git-repository.js";

async function createRepositoryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-config-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

describe("loadConfig", () => {
  it("uses the recommended profile when no config exists", async () => {
    const root = await createRepositoryRoot();

    const config = await loadConfig(root);

    expect(config.schemaVersion).toBe(2);
    expect(config.profile).toBe("recommended");
    expect(config.checks.formatting).toEqual({
      severity: "error",
      when: "relevant",
      engine: "managed",
      settings: {
        printWidth: 80,
        tabWidth: 2,
        useTabs: false,
        semi: true,
        singleQuote: false,
        quoteProps: "as-needed",
        jsxSingleQuote: false,
        trailingComma: "all",
        bracketSpacing: true,
        bracketSameLine: false,
        arrowParens: "always",
        proseWrap: "preserve",
        endOfLine: "lf",
        singleAttributePerLine: false,
      },
    });
    expect(config.checks.types).toEqual({
      severity: "error",
      when: "relevant",
    });
    expect(config.checks.duplication).toEqual({
      severity: "off",
      when: "relevant",
      threshold: 5,
      settings: { minLines: 5, minTokens: 50, mode: "mild" },
    });
    expect(config.failOnIncomplete).toBe(true);
    expect(config.overrides).toEqual([]);
    expect(config.exclusions).toEqual([]);
    expect(config.reporting).toEqual({
      messages: "contextual",
      projectEslintMessages: "redacted",
      source: "interactive",
      terminalFindingLimit: 25,
      temporaryReportMaxAge: "24h",
      agentGuidance: {
        opening: "",
        nextStep: "",
      },
    });
  });

  it.skipIf(process.platform === "win32")(
    "surfaces ELOOP instead of treating a symlink loop as no config",
    async () => {
      const root = await createRepositoryRoot();
      await symlink(".zedbeerc.jsonc", join(root, ".zedbeerc.jsonc"));

      await expect(loadConfig(root)).rejects.toMatchObject({
        code: "ELOOP",
      });
    },
  );

  it("reports project ESLint policy contradictions as actionable configuration errors", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        checks: { lint: { engine: "project", severity: "off" } },
      }),
    );
    await expect(loadConfig(root)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: expect.stringMatching(/Project ESLint.*lint is off/u),
    });
  });

  it("applies the configured reporting policy", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        reporting: {
          source: "always",
          terminalFindingLimit: "all",
          temporaryReportMaxAge: "7d",
          agentGuidance: {
            opening: "Read the complete report and follow TEAM.md.",
            nextStep: "Fix blocking findings before asking for review.",
          },
        },
      }),
    );

    expect((await loadConfig(root)).reporting).toEqual({
      messages: "contextual",
      projectEslintMessages: "redacted",
      source: "always",
      terminalFindingLimit: "all",
      temporaryReportMaxAge: "7d",
      agentGuidance: {
        opening: "Read the complete report and follow TEAM.md.",
        nextStep: "Fix blocking findings before asking for review.",
      },
    });
  });

  it("normalizes whitespace-only agent guidance to blank strings", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        reporting: {
          agentGuidance: { opening: "   ", nextStep: "  " },
        },
      }),
    );

    expect((await loadConfig(root)).reporting.agentGuidance).toEqual({
      opening: "",
      nextStep: "",
    });
  });

  it("parses comments and applies per-check overrides", async () => {
    const root = await createRepositoryRoot();
    const configPath = join(root, ".zedbeerc.jsonc");
    await writeFile(
      configPath,
      `{
        // Repository policy
        "schemaVersion": 2,
        "profile": "fast",
        "checks": {
          "formatting": { "severity": "warn", "when": "always" }
        }
      }`,
    );

    const config = await loadConfig(root);

    expect(config.schemaVersion).toBe(2);
    expect(config.profile).toBe("fast");
    expect(config.checks.formatting).toEqual({
      severity: "warn",
      when: "always",
      engine: "managed",
      settings: {
        printWidth: 80,
        tabWidth: 2,
        useTabs: false,
        semi: true,
        singleQuote: false,
        quoteProps: "as-needed",
        jsxSingleQuote: false,
        trailingComma: "all",
        bracketSpacing: true,
        bracketSameLine: false,
        arrowParens: "always",
        proseWrap: "preserve",
        endOfLine: "lf",
        singleAttributePerLine: false,
      },
    });
    expect(config.checks.types).toEqual({ severity: "off", when: "relevant" });
    expect(config.failOnIncomplete).toBe(true);
    expect(config.overrides).toEqual([]);
    expect(config.configPath).toBe(configPath);
  });

  it("supports severity shorthand and fail-open override", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        profile: "thorough",
        checks: { formatting: "off" },
        failOnIncomplete: false,
      }),
    );

    const config = await loadConfig(root);

    expect(config.checks.formatting).toEqual({
      severity: "off",
      when: "relevant",
      engine: "managed",
      settings: {
        printWidth: 80,
        tabWidth: 2,
        useTabs: false,
        semi: true,
        singleQuote: false,
        quoteProps: "as-needed",
        jsxSingleQuote: false,
        trailingComma: "all",
        bracketSpacing: true,
        bracketSameLine: false,
        arrowParens: "always",
        proseWrap: "preserve",
        endOfLine: "lf",
        singleAttributePerLine: false,
      },
    });
    expect(config.failOnIncomplete).toBe(false);
  });

  it("loads configured path exclusions with normalized reason text", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        profile: "fast",
        checks: { formatting: "warn" },
        exclusions: [
          {
            files: ["test/**", "./fixtures/legacy/**"],
            checks: ["formatting", "lint"],
            reason: " legacy path checks disabled intentionally ",
          },
        ],
      }),
    );

    const config = await loadConfig(root);

    expect(config.exclusions).toEqual([
      {
        files: ["test/**", "fixtures/legacy/**"],
        checks: ["formatting", "lint"],
        reason: "legacy path checks disabled intentionally",
      },
    ]);
  });

  it("loads an explicit JSONC path selected by the CLI", async () => {
    const root = await createRepositoryRoot();
    const configPath = join(root, "config", "zedbee.jsonc");
    await mkdir(join(root, "config"), { recursive: true });
    await writeFile(
      configPath,
      '{"schemaVersion":2,"profile":"fast","checks":{"formatting":"warn"}}',
    );

    const config = await loadConfig(root, configPath);

    expect(config.profile).toBe("fast");
    expect(config.checks.formatting.severity).toBe("warn");
    expect(config.configPath).toBe(configPath);
  });

  it("accepts only the supported option fields for each managed check", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        checks: {
          formatting: { settings: { printWidth: 100, singleQuote: true } },
          lint: { when: "always" },
          cyclomaticComplexity: { max: 20, blockWorsening: true },
          readabilityComplexity: {
            severity: "warn",
            max: 15,
            blockWorsening: false,
          },
          duplication: { threshold: 5, settings: { mode: "weak" } },
          reactCorrectness: { severity: "warn" },
          reactAccessibility: { when: "always" },
          vulnerabilities: { onUnavailable: "warn" },
        },
      }),
    );

    const config = await loadConfig(root);

    expect(config.checks.formatting).toMatchObject({
      severity: "error",
      when: "relevant",
      settings: {
        printWidth: 100,
        tabWidth: 2,
        singleQuote: true,
      },
    });
    expect(config.checks.lint).toEqual({
      engine: "managed",
      severity: "error",
      when: "always",
      rules: {},
      typeInformation: "required",
    });
    expect(config.checks.cyclomaticComplexity).toEqual({
      severity: "error",
      when: "relevant",
      max: 20,
      blockWorsening: true,
    });
    expect(config.checks.readabilityComplexity).toEqual({
      severity: "warn",
      when: "relevant",
      max: 15,
      blockWorsening: false,
    });
    expect(config.checks.duplication).toEqual({
      severity: "off",
      when: "relevant",
      threshold: 5,
      settings: { minLines: 5, minTokens: 50, mode: "weak" },
    });
    expect(config.checks.reactCorrectness).toMatchObject({
      severity: "warn",
      rules: {},
    });
    expect(config.checks.reactAccessibility).toMatchObject({
      when: "always",
      rules: {},
    });
    expect(config.checks.vulnerabilities).toEqual({
      severity: "off",
      when: "relevant",
      onUnavailable: "warn",
    });
  });

  it.each([
    ".zedbeerc.js",
    ".zedbeerc.cjs",
    ".zedbeerc.mjs",
    ".zedbeerc.ts",
    ".zedbeerc.json",
  ])("rejects unsupported configuration file %s", async (filename) => {
    const root = await createRepositoryRoot();
    await writeFile(join(root, filename), "export default {};\n");

    await expect(loadConfig(root)).rejects.toMatchObject({
      code: "CONFIG_UNSUPPORTED",
    });
  });

  it.each([
    {
      name: "unsupported schema version",
      source: '{"schemaVersion":3,"profile":"fast"}',
    },
    {
      name: "unknown check",
      source: '{"schemaVersion":2,"checks":{"mystery":"error"}}',
    },
    {
      name: "invalid severity",
      source: '{"schemaVersion":2,"checks":{"formatting":"fatal"}}',
    },
    {
      name: "invalid duplication threshold",
      source:
        '{"schemaVersion":2,"checks":{"duplication":{"severity":"error","threshold":-1}}}',
    },
    {
      name: "threshold on a check that does not support it",
      source:
        '{"schemaVersion":2,"checks":{"lint":{"severity":"error","threshold":5}}}',
    },
    {
      name: "invalid vulnerability availability mode",
      source:
        '{"schemaVersion":2,"checks":{"vulnerabilities":{"severity":"error","onUnavailable":"sometimes"}}}',
    },
    {
      name: "obsolete offline vulnerability mode",
      source:
        '{"schemaVersion":2,"checks":{"vulnerabilities":{"severity":"error","network":"offline"}}}',
    },
    {
      name: "availability mode on a non-vulnerability check",
      source:
        '{"schemaVersion":2,"checks":{"structuralSecurity":{"severity":"error","onUnavailable":"warn"}}}',
    },
    {
      name: "unknown per-check option",
      source:
        '{"schemaVersion":2,"checks":{"cyclomaticComplexity":{"severity":"error","maximum":20}}}',
    },
    {
      name: "unknown formatting setting",
      source:
        '{"schemaVersion":2,"checks":{"formatting":{"settings":{"filepath":"src/index.ts"}}}}',
    },
    {
      name: "unreleased mistaken formatting setting",
      source:
        '{"schemaVersion":2,"checks":{"formatting":{"settings":{"embeddedLanguageFormatting":"off"}}}}',
    },
    {
      name: "invalid formatting setting",
      source:
        '{"schemaVersion":2,"checks":{"formatting":{"settings":{"printWidth":0}}}}',
    },
    {
      name: "unknown duplication setting",
      source:
        '{"schemaVersion":2,"checks":{"duplication":{"settings":{"minimumLines":5}}}}',
    },
    {
      name: "invalid duplication mode",
      source:
        '{"schemaVersion":2,"checks":{"duplication":{"settings":{"mode":"medium"}}}}',
    },
    {
      name: "wrong-owner managed rule",
      source:
        '{"schemaVersion":2,"checks":{"lint":{"rules":{"jsx-a11y/no-autofocus":"warn"}}}}',
    },
    {
      name: "unsupported private rule",
      source:
        '{"schemaVersion":2,"checks":{"reactCorrectness":{"rules":{"company/private-rule":"error"}}}}',
    },
    {
      name: "invalid managed rule option",
      source:
        '{"schemaVersion":2,"overrides":[{"files":["packages/web/**"],"checks":{"lint":{"rules":{"no-restricted-syntax":["error",{"selector":42}]}}}}]}',
    },
    {
      name: "invalid source excerpt reporting policy",
      source: '{"schemaVersion":2,"reporting":{"source":"sometimes"}}',
    },
    {
      name: "zero terminal finding limit",
      source: '{"schemaVersion":2,"reporting":{"terminalFindingLimit":0}}',
    },
    {
      name: "negative terminal finding limit",
      source: '{"schemaVersion":2,"reporting":{"terminalFindingLimit":-1}}',
    },
    {
      name: "fractional terminal finding limit",
      source: '{"schemaVersion":2,"reporting":{"terminalFindingLimit":1.5}}',
    },
    {
      name: "unsafe terminal finding limit",
      source:
        '{"schemaVersion":2,"reporting":{"terminalFindingLimit":9007199254740992}}',
    },
    {
      name: "numeric string terminal finding limit",
      source: '{"schemaVersion":2,"reporting":{"terminalFindingLimit":"25"}}',
    },
    {
      name: "numeric zero temporary report age",
      source: '{"schemaVersion":2,"reporting":{"temporaryReportMaxAge":0}}',
    },
    {
      name: "negative numeric temporary report age",
      source: '{"schemaVersion":2,"reporting":{"temporaryReportMaxAge":-1}}',
    },
    {
      name: "fractional numeric temporary report age",
      source: '{"schemaVersion":2,"reporting":{"temporaryReportMaxAge":1.5}}',
    },
    {
      name: "unsafe numeric temporary report age",
      source:
        '{"schemaVersion":2,"reporting":{"temporaryReportMaxAge":9007199254740992}}',
    },
    {
      name: "unitless temporary report age",
      source: '{"schemaVersion":2,"reporting":{"temporaryReportMaxAge":"5"}}',
    },
    {
      name: "unknown reporting setting",
      source: '{"schemaVersion":2,"reporting":{"unexpected":true}}',
    },
    {
      name: "malformed JSONC",
      source: '{"schemaVersion":2,"checks":',
    },
  ])("rejects $name without echoing source", async ({ source }) => {
    const root = await createRepositoryRoot();
    await writeFile(join(root, ".zedbeerc.jsonc"), source);

    const error = await loadConfig(root).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).not.toContain(source);
  });

  it("reports the invalid setting path without echoing the invalid value", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      '{"schemaVersion":2,"checks":{"formatting":{"settings":{"parser":"secret-parser-name"}}}}',
    );

    const error = await loadConfig(root).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).toContain("checks.formatting.settings.parser");
    expect(String(error)).toContain("printWidth");
    expect(String(error)).not.toContain("secret-parser-name");
  });

  it("reports override setting paths with nearby supported setting names", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      '{"schemaVersion":2,"overrides":[{"files":["packages/web/**"],"checks":{"formatting":{"settings":{"parser":"secret-parser-name"}}}}]}',
    );

    const error = await loadConfig(root).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).toContain(
      "overrides.0.checks.formatting.settings.parser",
    );
    expect(String(error)).toContain("printWidth");
    expect(String(error)).not.toContain("secret-parser-name");
  });

  it("reports policy object paths with nearby supported policy fields", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      '{"schemaVersion":2,"checks":{"cyclomaticComplexity":{"maximum":20}}}',
    );

    const error = await loadConfig(root).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).toContain("checks.cyclomaticComplexity.maximum");
    expect(String(error)).toContain("max");
    expect(String(error)).toContain("blockWorsening");
  });

  it("omits supported-name suggestions when no nearby field is unambiguous", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      '{"schemaVersion":2,"checks":{"mystery":"error"}}',
    );

    const error = await loadConfig(root).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).toContain("checks.mystery");
    expect(String(error)).not.toContain("Supported settings include");
  });

  it.each([
    {
      name: "missing files",
      override: { checks: { lint: "warn" } },
    },
    {
      name: "empty files",
      override: { files: [], checks: { lint: "warn" } },
    },
    {
      name: "empty pattern",
      override: { files: [""], checks: { lint: "warn" } },
    },
    {
      name: "parent traversal",
      override: { files: ["packages/../outside/**"], checks: { lint: "warn" } },
    },
    {
      name: "POSIX absolute path",
      override: { files: ["/packages/web/**"], checks: { lint: "warn" } },
    },
    {
      name: "Windows drive path",
      override: { files: ["C:/packages/web/**"], checks: { lint: "warn" } },
    },
    {
      name: "Windows UNC path",
      override: { files: ["//server/share/**"], checks: { lint: "warn" } },
    },
    {
      name: "backslash-obscured traversal",
      override: {
        files: ["packages\\..\\outside\\**"],
        checks: { lint: "warn" },
      },
    },
    {
      name: "unknown check",
      override: { files: ["packages/web/**"], checks: { mystery: "warn" } },
    },
    {
      name: "file-scoped availability policy",
      override: {
        files: ["packages/web/**"],
        checks: { vulnerabilities: { onUnavailable: "warn" } },
      },
    },
  ])("rejects an override with $name", async ({ override }) => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({ schemaVersion: 2, overrides: [override] }),
    );

    await expect(loadConfig(root)).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });
  });

  it("preserves override declaration order, safe globs, and explicit patch fields", async () => {
    const root = await createRepositoryRoot();
    await writeFile(
      join(root, ".zedbeerc.jsonc"),
      JSON.stringify({
        schemaVersion: 2,
        overrides: [
          {
            files: ["packages/web/**", "apps/*/src/**/*.tsx"],
            checks: {
              reactAccessibility: "warn",
              cyclomaticComplexity: { max: 25 },
            },
          },
          {
            files: ["packages/web/test/**"],
            checks: {
              reactAccessibility: { when: "always" },
              cyclomaticComplexity: { blockWorsening: false },
            },
          },
        ],
      }),
    );

    const config = await loadConfig(root);

    expect(
      config.overrides.map(({ files, checks }) => ({ files, checks })),
    ).toEqual([
      {
        files: ["packages/web/**", "apps/*/src/**/*.tsx"],
        checks: {
          cyclomaticComplexity: { max: 25 },
          reactAccessibility: { severity: "warn" },
        },
      },
      {
        files: ["packages/web/test/**"],
        checks: {
          cyclomaticComplexity: { blockWorsening: false },
          reactAccessibility: { when: "always" },
        },
      },
    ]);
    expect(
      config.overrides[0]?.configurationOrigins.reactAccessibility,
    ).toEqual({
      severity: {
        kind: "override",
        index: 0,
        files: ["packages/web/**", "apps/*/src/**/*.tsx"],
      },
    });
    expect(
      config.overrides[1]?.configurationOrigins.cyclomaticComplexity,
    ).toEqual({
      blockWorsening: {
        kind: "override",
        index: 1,
        files: ["packages/web/test/**"],
      },
    });
  });
});

describe("loadConfigFromCommit", () => {
  it("uses the strict committed policy despite weaker indexed and working policies", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"thorough"}\n',
    );
    await repository.commitAll("strict target policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"recommended"}\n',
    );

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("thorough");
  });

  it("uses defaults when the target commit has no configuration", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target without configuration");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"thorough"}\n',
    );
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("recommended");
  });

  it("loads a configuration newly added in the supplied target commit", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("base");
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.commitAll("add configuration");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("fast");
  });

  it("loads an explicit repository-local configuration from the target commit", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "config/ci-policy.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.commitAll("explicit policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write(
      "config/ci-policy.jsonc",
      '{"schemaVersion":2,"profile":"thorough"}\n',
    );

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
      explicitConfigPath: join(repository.root, "config", "ci-policy.jsonc"),
    });

    expect(config.profile).toBe("fast");
  });

  it.skipIf(process.platform === "win32")(
    "treats an explicit magic-looking path as a literal committed filename",
    async () => {
      const repository = await createGitRepository();
      const configName = ":(glob)ci-policy.jsonc";
      await repository.write(
        configName,
        '{"schemaVersion":2,"profile":"thorough"}\n',
      );
      await repository.commitAll("strict magic-name policy");
      const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
      await repository.write(
        configName,
        '{"schemaVersion":2,"profile":"fast"}\n',
      );
      await repository.git(["add", "--", configName]);
      await repository.write(
        configName,
        '{"schemaVersion":2,"profile":"recommended"}\n',
      );

      const config = await loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        explicitConfigPath: join(repository.root, configName),
      });

      expect(config.profile).toBe("thorough");
    },
  );

  it("rejects an unsupported configuration committed in the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write(".zedbeerc.js", "export default {};\n");
    await repository.commitAll("unsupported policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_UNSUPPORTED" });
  });

  it("accepts a regular executable configuration blob from the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);
    await repository.git(["update-index", "--chmod=+x", ".zedbeerc.jsonc"]);
    await repository.git(["commit", "--message", "executable policy"]);
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("fast");
  });

  it.runIf(process.platform !== "win32")(
    "rejects a symbolic link configuration in the target tree",
    async () => {
      const repository = await createGitRepository();
      await repository.write("actual-policy", '{"schemaVersion":2}\n');
      await symlink("actual-policy", join(repository.root, ".zedbeerc.jsonc"));
      await repository.commitAll("symlink policy");
      const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

      await expect(
        loadConfigFromCommit({
          repositoryRoot: repository.root,
          git: new GitClient(repository.root),
          targetCommit,
        }),
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    },
  );

  it("rejects a submodule configuration entry in the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("base");
    const objectId = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${objectId},.zedbeerc.jsonc`,
    ]);
    await repository.git(["commit", "--message", "submodule policy"]);
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects an oversized configuration blob from the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      `{"schemaVersion":2,"profile":"fast"}${" ".repeat(1024 * 1024)}`,
    );
    await repository.commitAll("oversized policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects malformed target-tree output without exposing it", async () => {
    const malformedOutput = "not a tree record secret-value";
    const git = {
      async run() {
        return { stdout: malformedOutput, stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;

    const error = await loadConfigFromCommit({
      repositoryRoot: "/repository",
      git,
      targetCommit: "a".repeat(40),
    }).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).not.toContain(malformedOutput);
  });

  it.each([
    {
      name: "duplicate terminated records",
      output:
        "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\tpolicy.jsonc\\0" +
        "100644 blob bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\tpolicy.jsonc\\0",
    },
    {
      name: "a wrong returned path",
      output:
        "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\tdifferent.jsonc\\0",
    },
    {
      name: "an invalid object ID",
      output: "100644 blob not-an-object-id\\tpolicy.jsonc\\0",
    },
  ])("rejects malformed target-tree output with $name", async ({ output }) => {
    const git = {
      async run() {
        return { stdout: output, stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: "/repository",
        git,
        targetCommit: "a".repeat(40),
        explicitConfigPath: "/repository/policy.jsonc",
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects a missing explicit repository-local configuration", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target without explicit configuration");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        explicitConfigPath: join(repository.root, "config", "missing.jsonc"),
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects explicit external configuration in committed mode", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const externalRoot = await createRepositoryRoot();
    const configPath = join(externalRoot, "external.jsonc");
    await writeFile(configPath, '{"schemaVersion":2,"profile":"fast"}\n');

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        explicitConfigPath: configPath,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("preserves abort errors while reading the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const controller = new AbortController();
    controller.abort();

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "GIT_ABORTED" });
  });

  it("uses bounded literal Git tree and blob reads", async () => {
    const calls: Array<{
      args: readonly string[];
      maxOutputBytes: number | undefined;
    }> = [];
    const objectId = "b".repeat(40);
    const git = {
      async run(
        args: readonly string[],
        options: { maxOutputBytes?: number } = {},
      ) {
        calls.push({ args, maxOutputBytes: options.maxOutputBytes });
        if (args[0] === "ls-tree") {
          return {
            stdout: `100644 blob ${objectId}\tsub dir/ci policy.jsonc\0`,
            stderr: "",
            exitCode: 0,
          };
        }
        return {
          stdout: '{"schemaVersion":2,"profile":"fast"}\n',
          stderr: "",
          exitCode: 0,
        };
      },
    } as unknown as GitClient;

    const config = await loadConfigFromCommit({
      repositoryRoot: "/repository",
      git,
      targetCommit: "a".repeat(40),
      explicitConfigPath: "/repository/sub dir/ci policy.jsonc",
    });

    expect(config.profile).toBe("fast");
    expect(calls).toEqual([
      {
        args: [
          "ls-tree",
          "-z",
          "a".repeat(40),
          "--",
          ":(literal)sub dir/ci policy.jsonc",
        ],
        maxOutputBytes: 64 * 1024,
      },
      {
        args: ["cat-file", "blob", objectId],
        maxOutputBytes: 1024 * 1024,
      },
    ]);
  });
});

describe("selected configuration rejects working-copy fallback", () => {
  it("rejects external configuration in both index and commit modes before Git access", async () => {
    const parent = await createRepositoryRoot();
    const root = join(parent, "repo");
    await mkdir(root);
    const external = join(parent, "external.jsonc");
    await writeFile(
      external,
      JSON.stringify({ schemaVersion: 2, profile: "fast" }),
    );
    const git = {
      run() {
        throw new Error("Unexpected Git access");
      },
    } as unknown as GitClient;
    await expect(
      loadConfigFromIndex(root, git, external),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(
      loadConfigFromCommit({
        repositoryRoot: root,
        git,
        targetCommit: "a".repeat(40),
        explicitConfigPath: external,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    // Deliberate working-copy loading remains explicit for setup/diagnostics.
    expect((await loadConfig(root, external)).profile).toBe("fast");
  });
});
