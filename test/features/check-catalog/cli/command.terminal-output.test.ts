import { describe, expect, it } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { CHECK_IDS } from "../../../../src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../../src/core/configuration/resolved-config.js";
import { ConfigError } from "../../../../src/core/configuration/config-error.js";
import {
  REPOSITORY_NOT_FOUND,
  RepositoryNotFoundError,
} from "../../../../src/core/git/repository-root.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import {
  terminal,
  dependencies,
  formattingSettingLabels,
  configuredDependencies,
  configWithMutableLintRule,
} from "./command-fixture.js";
import { stripAnsi } from "../../../helpers/terminal-frame.js";

function configWithOverrides(
  overrides: ResolvedConfig["overrides"],
): ResolvedConfig {
  const base = resolveConfig({ schemaVersion: 2, profile: "thorough" });
  return {
    ...base,
    overrides,
  };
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

it.each([
  {
    name: "a settings mistake",
    error: new ConfigError(
      "CONFIG_INVALID",
      "Invalid Zedbee configuration at .zedbeerc.jsonc:3:5 (check): unknown setting.",
      "/repo/.zedbeerc.jsonc",
    ),
    reason:
      "Invalid Zedbee configuration at .zedbeerc.jsonc:3:5 (check): unknown setting.\nCorrect .zedbeerc.jsonc, stage it, and try again.\n",
  },
  {
    name: "a folder outside any repository",
    error: new RepositoryNotFoundError(
      "GIT_COMMAND_FAILED",
      "/private/tmp/secret",
    ),
    reason: REPOSITORY_NOT_FOUND,
  },
])("says why it failed for $name", async ({ error, reason }) => {
  const io = terminal();
  const result = await executeChecksCommand(
    { cwd: "/repo", format: "text", color: false },
    io,
    {
      ...dependencies,
      inspectChecks: () => Promise.reject(error),
    },
  );

  expect(result.exitCode).toBe(2);
  expect(io.stderr.join("")).toBe(
    `Zedbee could not describe the configured checks.\n${reason}`,
  );
});
