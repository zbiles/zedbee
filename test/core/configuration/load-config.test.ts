import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../src/core/configuration/load-config.js";
import { createRepositoryRoot } from "./load-config-fixture.js";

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
