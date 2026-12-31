import { describe, expect, it } from "vitest";
import { renderText } from "../../../../../../src/features/scan/domain/report/formats/text.js";
import {
  createFinding,
  createMissingExportFinding,
  createReport,
  missingExportPath,
} from "../../../../../helpers/scan-report.js";
import { fixtureTerminalWidth } from "./text-fixture.js";

describe("renderText", () => {
  it.each([40, 80])(
    "identifies the blocker in the %s-column verdict",
    (width) => {
      const blocker = createMissingExportFinding();
      const secondBlocker = createFinding({
        id: "other",
        check: "types",
        rule: "other-rule",
        location: { file: "web/src/z.ts", startLine: 1 },
      });
      const warning = createFinding({ id: "warning", severity: "warning" });
      const report = createReport({
        outcome: "blocked",
        exitCode: 1,
        summary: {
          passed: 0,
          warnings: 1,
          failed: 2,
          incomplete: 0,
          findings: [warning, blocker, secondBlocker],
        },
      });
      const output = renderText(report, {
        width,
        color: false,
        presentation: {
          automatic: true,
          reportStatus: "unavailable",
          completeOutputFallback: true,
          findings: [warning, blocker, secondBlocker],
          totalFindingCount: 3,
          abbreviated: false,
          warnings: [],
        },
      });
      const verdict = output.split("SCAN RESULT")[1]!;
      const compact = verdict.replace(/[│█\s]/gu, "");
      expect(verdict).toContain("COMMIT BLOCKED");
      expect(verdict).toContain("TypeScript");
      expect(verdict).toContain("typescript/TS2305");
      expect(compact).toContain(missingExportPath + ":6:10");
      expect(compact).toContain("1moreblockingfinding");
      expect(verdict).not.toContain("other-rule");
    },
  );

  it("stacks finding locations and wraps descriptions at 40 columns", () => {
    const finding = createFinding({
      check: "lint",
      rule: "no-unused-vars",
      message: "Variable is assigned but never used.",
      location: { file: "src/app.ts", startLine: 42, startColumn: 7 },
      remediation: "Remove it or use the value.",
      sourceExcerpt: {
        line: 42,
        text: "const unused = calculateValue()",
        redacted: false,
        truncated: false,
      },
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 40, color: false });

    expect(output).toContain(
      [
        "ESLint  no-unused-vars",
        "                           src/app.ts:42",
        "  42 │ const unused = calculateValue()",
        "       Issue: Variable is assigned but",
        "              never used.",
        "       Fix: Remove it or use the value.",
      ].join("\n"),
    );
    expect(
      Math.max(...output.split("\n").map((line) => [...line].length)),
    ).toBeLessThanOrEqual(40);
  });

  it("wraps long messages and never emits ANSI when color is disabled", () => {
    const finding = createFinding({
      message:
        "This message contains enough words that it must wrap within a narrow terminal width.",
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 44, color: false });

    expect(output).not.toMatch(/\u001B\[[0-9;]*m/);
    expect(
      Math.max(...output.split("\n").map((line) => line.length)),
    ).toBeLessThanOrEqual(44);
  });

  it("uses white section names, gray body text, and yellow remediation when color is enabled", () => {
    const finding = createFinding({
      message: "A blocking issue was found.",
      remediation: "Run the managed fix.",
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 80, color: true });

    expect(output).toContain("\u001b[38;5;231mTHAT STINGS");
    expect(output).toContain("\u001b[38;5;145mFormatting · prettier");
    expect(output).toContain("\u001b[38;5;231mPrettier  prettier");
    expect(output).toContain("\u001b[38;5;145m       Issue:");
    expect(output).toContain("\u001b[38;5;221m       Fix:");
  });

  it("colors the Fix label and zedbee fix command yellow while keeping its explanation white", () => {
    const finding = createFinding({
      remediation:
        "Run npx --no-install zedbee fix formatting, then stage the result.",
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 100, color: true });

    expect(output).toContain(
      "\u001b[38;5;221m       Fix:\u001b[39m" +
        "\u001b[38;5;231m Run npx --no-install \u001b[39m" +
        "\u001b[38;5;221mzedbee fix\u001b[39m" +
        "\u001b[38;5;231m formatting, then stage the result.\u001b[39m",
    );
  });

  it("renders every managed finding check name in white", () => {
    const finding = createFinding({ check: "structuralSecurity" });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    expect(renderText(report, { width: 80, color: true })).toContain(
      "\u001b[38;5;231mast-grep  prettier",
    );
  });

  it("replaces a bidi format control before rendering source text", () => {
    const finding = createFinding({
      sourceExcerpt: {
        line: 2,
        text: "const BIDI_MARKER = 'before\u202eafter';",
        redacted: false,
        truncated: false,
      },
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 80, color: false });

    expect(output).toContain("BIDI_MARKER = 'before�after'");
    expect(output).not.toContain("\u202e");
  });

  it("bounds every text line at the minimum 20-column width", () => {
    const finding = createFinding({
      check: "dependencyArchitecture",
      rule: "a-very-long-rule-name-without-breaks",
      message: "A long diagnostic message that needs multiple lines.",
      location: {
        file: "packages/application/src/very-long-file-name.ts",
        startLine: 1234,
      },
      sourceExcerpt: {
        line: 1234,
        text: "const veryLongIdentifierWithoutWhitespace = true;",
        redacted: false,
        truncated: true,
      },
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 20, color: false });

    expect(
      Math.max(...output.split("\n").map((line) => [...line].length)),
    ).toBeLessThanOrEqual(20);
    expect(output).not.toMatch(/\u001B\[[0-9;]*m/u);
  });

  it.each([20, 40])(
    "bounds CJK, combining, and emoji report content to %i terminal cells",
    (width) => {
      const finding = createFinding({
        check: "lint",
        rule: "界面-rule",
        message: "修复界面 cafe\u0301 与 emoji 🚀 message now.",
        location: { file: "src/界面/组件.ts", startLine: 42 },
        remediation: "修复配置并重试 cafe\u0301 🚀 safely.",
        sourceExcerpt: {
          line: 42,
          text: "cafe\u0301 🚀 界面 source",
          redacted: false,
          truncated: false,
        },
      });
      const report = createReport({
        outcome: "incomplete",
        exitCode: 2,
        checks: [
          {
            checkId: "lint",
            status: "incomplete",
            durationMs: 1,
            findings: [],
            error: {
              code: "ANALYSIS_FAILED",
              message: "界面检查无法完成 cafe\u0301 🚀 message.",
              path: "src/界面/组件.ts",
              remediation: "修复配置并重试 cafe\u0301 🚀 safely.",
            },
          },
        ],
        summary: {
          passed: 0,
          warnings: 0,
          failed: 1,
          incomplete: 1,
          findings: [finding],
        },
      });

      const output = renderText(report, { width, color: false });

      expect(output).toContain("cafe\u0301");
      expect(output).toContain("🚀");
      expect(
        Math.max(...output.split("\n").map(fixtureTerminalWidth)),
      ).toBeLessThanOrEqual(width);
      expect(output).not.toMatch(/e\n\u0301/u);
    },
  );

  it("consumes a producer-truncated excerpt without duplicating its ellipsis", () => {
    const finding = createFinding({
      sourceExcerpt: {
        line: 2,
        text: "const bounded = value…",
        redacted: false,
        truncated: true,
      },
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    const output = renderText(report, { width: 60, color: false });

    expect(output).toContain("2 │ const bounded = value…");
    expect(output.match(/…/gu)).toHaveLength(1);
    expect(output).not.toContain("……");
  });

  it("rejects terminal control sequences at the renderer boundary", () => {
    const finding = createFinding({ message: "unsafe\u001b[2Joutput" });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 1,
        incomplete: 0,
        findings: [finding],
      },
    });

    expect(() => renderText(report, { width: 80, color: false })).toThrow(
      /display text/i,
    );
  });
});
