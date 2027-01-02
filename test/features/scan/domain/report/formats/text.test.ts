import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { sanitizeCheckResult } from "../../../../../../src/core/checks/results/sanitize-result.js";
import { validateReportableSnapshotPath } from "../../../../../../src/core/git/snapshot/path.js";
import { renderText } from "../../../../../../src/features/scan/domain/report/formats/text.js";
import {
  createFinding,
  createReport,
} from "../../../../../helpers/scan-report.js";

describe("renderText", () => {
  it("keeps explicit text complete and free of automatic callouts", () => {
    const finding = createFinding({ id: "complete", rule: "complete" });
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

    const output = renderText(report, { width: 100, color: false });

    expect(output).toContain("THAT STINGS");
    expect(output).toContain("complete");
    expect(output).not.toContain("AGENT GUIDANCE");
    expect(output).not.toContain("COMPLETE REPORT");
    expect(output).not.toContain("SCAN RESULT");
  });

  it("renders managed commands in complete non-abbreviated text", () => {
    const finding = createFinding({
      check: "lint",
      automaticFix: {
        available: true,
        command: ["npx", "--no-install", "zedbee", "fix", "lint"],
        scope: "finding",
        writes: "working-tree",
        stagesChanges: false,
      },
    });
    const output = renderText(
      createReport({
        outcome: "blocked",
        exitCode: 1,
        summary: {
          passed: 0,
          warnings: 0,
          failed: 1,
          incomplete: 0,
          findings: [finding],
        },
      }),
      { width: 100, color: false },
    );

    expect(output).toContain("NEXT STEP");
    expect(output.match(/npx --no-install zedbee fix lint/gu)).toHaveLength(1);
  });

  it("renders a concise passing report", () => {
    expect(renderText(createReport(), { width: 80, color: false })).toBe(
      [
        "BEE-UTIFUL",
        "All checks passed. Commit allowed.",
        "1 passed · 0 warnings",
        "1 check run · 0 skipped · 0 incomplete",
        "",
      ].join("\n"),
    );
  });

  it("renders an empty staged change as a successful no-op", () => {
    const report = createReport({
      changedFileCount: 0,
      checks: [],
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 0,
        findings: [],
      },
    });

    expect(renderText(report, { width: 80, color: false })).toContain(
      "No staged changes. Commit allowed.",
    );
    for (const presentation of [
      undefined,
      {
        automatic: true,
        reportStatus: "unavailable" as const,
        findings: [],
        totalFindingCount: 0,
        abbreviated: false,
        warnings: [],
      },
    ]) {
      const output = renderText(report, {
        width: 160,
        color: false,
        ...(presentation === undefined ? {} : { presentation }),
      });
      expect(output).toContain("scan --working-tree");
      expect(output).toContain("Committed content was not checked.");
      expect(output).toContain("scan --base HEAD~1");
      expect(output).toContain("pre-stack base");
    }
    expect(
      renderText(
        createReport({ ...report, outcome: "incomplete", exitCode: 2 }),
        { width: 160, color: false },
      ),
    ).not.toContain("Committed content was not checked.");
    const installed = renderText(
      createReport({
        ...report,
        installedCliCommand: ["node", "./web/node_modules/zedbee/dist/cli.js"],
      }),
      { width: 200, color: false },
    );
    expect(installed).toContain(
      "node ./web/node_modules/zedbee/dist/cli.js scan --base HEAD~1",
    );
    const merge = renderText(
      createReport({
        ...report,
        mergeParents: ["a".repeat(40), "b".repeat(40)],
      }),
      { width: 160, color: false },
    );
    expect(merge).not.toContain("Committed content was not checked.");
  });

  it("renders the validated committed source identity with shortened object IDs", () => {
    const report = createReport({
      mode: "base",
      baseline: "a".repeat(64),
      target: "b".repeat(40),
      requestedBase: "origin/main",
      changedFileCount: 2,
    });

    const output = renderText(report, { width: 80, color: false });

    expect(output).toContain(
      "Committed changes · base origin/main · aaaaaaaaaaaa..bbbbbbbbbbbb",
    );
    expect(output).not.toContain("a".repeat(64));
    expect(output).not.toContain("b".repeat(40));
  });

  it("shows only safe requested-base provenance when resolution is incomplete", () => {
    const safeOutput = renderText(
      createReport({
        mode: "base",
        baseline: null,
        target: null,
        requestedBase: "origin/missing",
        outcome: "incomplete",
        exitCode: 2,
      }),
      { width: 80, color: false },
    );
    const unsafeBase = `origin/main\u202Ehidden`;
    const unsafeOutput = renderText(
      createReport({
        mode: "base",
        baseline: null,
        target: null,
        requestedBase: unsafeBase,
        outcome: "incomplete",
        exitCode: 2,
      }),
      { width: 80, color: false },
    );

    expect(safeOutput).toContain(
      "Committed changes · base origin/missing · unresolved",
    );
    expect(unsafeOutput).not.toContain(unsafeBase);
    expect(unsafeOutput).not.toContain("requested base");
  });

  it("renders an empty committed change without staged-only language", () => {
    const report = createReport({
      mode: "base",
      baseline: "a".repeat(40),
      target: "b".repeat(40),
      requestedBase: "origin/main",
      changedFileCount: 0,
      checks: [],
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 0,
        findings: [],
      },
    });

    const output = renderText(report, { width: 80, color: false });

    expect(output).toContain("No committed changes. Scan passed.");
    expect(output).toContain(
      "Committed changes · base origin/main · aaaaaaaaaaaa..bbbbbbbbbbbb",
    );
    expect(output).not.toMatch(/staged/iu);
  });

  it("does not report staged files as empty when every check is disabled", () => {
    const report = createReport({
      changedFileCount: 1,
      checks: [],
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 0,
        findings: [],
      },
    });

    expect(renderText(report, { width: 80, color: false })).toContain(
      "No checks ran for the selected changes. Commit allowed.",
    );
  });

  it("persists online vulnerability metadata disclosure in text output", () => {
    const report = createReport({
      networkDisclosures: [
        {
          checkId: "vulnerabilities",
          target: ".",
          services: ["api.osv.dev"],
          metadata: [
            "package names",
            "exact versions",
            "ecosystem identifiers",
          ],
        },
      ],
    });

    expect(renderText(report, { width: 80, color: false })).toContain(
      "NETWORK DISCLOSURE\n  vulnerabilities sent package names, exact versions, ecosystem identifiers to\n  api.osv.dev.",
    );
  });

  it("renders stable actionable findings and incomplete diagnostics", async () => {
    const created = await mkdtemp(join(tmpdir(), "zedbee-snapshot-text-"));
    const canonicalSnapshotRoot = await realpath(created);
    onTestFinished(() => rm(canonicalSnapshotRoot, { recursive: true }));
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
    const cleanup = sanitizeCheckResult(
      {
        checkId: "zedbee",
        status: "incomplete",
        durationMs: 4,
        findings: [],
        error: {
          code: "SNAPSHOT_CLEANUP_FAILED",
          message: "Zedbee could not remove its temporary snapshot.",
          path: "src/app.ts",
          remediation: "Remove the temporary directory manually.",
        },
      },
      {
        temporaryPath: validateReportableSnapshotPath(canonicalSnapshotRoot),
      },
    );
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 2,
        warnings: 0,
        failed: 1,
        incomplete: 1,
        findings: [finding],
      },
      checks: [cleanup],
    });

    const output = renderText(report, { width: 60, color: false });
    const completeDiagnosticOutput = renderText(report, {
      width: 120,
      color: false,
    });

    expect(output).toContain(
      "ESLint  no-unused-vars                         src/app.ts:42",
    );
    expect(output).toContain("  42 │ const unused = calculateValue()");
    expect(output).toContain(
      "       Issue: Variable is assigned but never used.",
    );
    expect(output).toContain("       Fix: Remove it or use the value.");
    expect(output).toContain("SNAPSHOT CLEANUP FAILED");
    expect(output).toContain("Zedbee could not remove its temporary snapshot.");
    expect(output).toContain("src/app.ts");
    expect(output).toContain("Remove the temporary directory manually.");
    expect(completeDiagnosticOutput).toContain(canonicalSnapshotRoot);
    expect(output.indexOf("SNAPSHOT CLEANUP FAILED")).toBeLessThan(
      output.indexOf("ESLint  no-unused-vars"),
    );
    expect(output).toContain("1 incomplete");
    expect(
      Math.max(...output.split("\n").map((line) => [...line].length)),
    ).toBeLessThanOrEqual(60);
  });

  it("renders secret source excerpts as redacted without secret text", () => {
    const finding = createFinding({
      check: "secrets",
      rule: "generic-api-key",
      location: { file: "src/app.ts", startLine: 42 },
      sourceExcerpt: {
        line: 42,
        text: "sk-live-seeded-secret",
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

    const output = renderText(report, { width: 60, color: false });

    expect(output).toContain("42 │ [redacted]");
    expect(output).not.toContain("sk-live-seeded-secret");
  });

  it("renders findings in deterministic report order without file groups", () => {
    const first = createFinding();
    const second = createFinding({
      id: "finding-2",
      rule: "other-rule",
      severity: "warning",
      location: { file: "src/value.ts", startLine: 5, endLine: 5 },
      message: "A second issue.",
    });
    const report = createReport({
      outcome: "blocked",
      exitCode: 1,
      summary: {
        passed: 2,
        warnings: 1,
        failed: 1,
        incomplete: 0,
        findings: [first, second],
      },
      checks: [
        {
          checkId: "formatting",
          status: "completed",
          durationMs: 4,
          findings: [first, second],
        },
      ],
    });

    const output = renderText(report, { width: 80, color: false });

    expect(output).toContain(
      "THAT STINGS\nFormatting · prettier\nsrc/value.ts:2",
    );
    expect(output).toContain("2 passed · 1 warning · 1 failed");
    expect(output.match(/src\/value\.ts/g)).toHaveLength(3);
    expect(output).toContain("Prettier  prettier");
    expect(output).toContain("Prettier  other-rule");
    expect(output).toContain(
      "Fix: Format the staged lines, then stage the result.",
    );
  });

  it("preserves the check and rule separator for repository findings", () => {
    const { location: _location, ...finding } = createFinding();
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

    expect(renderText(report, { width: 40, color: false })).toContain(
      "Prettier  prettier",
    );
  });

  it("renders incomplete analysis distinctly", () => {
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 1,
        findings: [],
      },
      checks: [
        {
          checkId: "formatting",
          status: "incomplete",
          incompleteDisposition: "block",
          durationMs: 2,
          findings: [],
          error: {
            code: "PRETTIER_FAILED",
            message: "Prettier could not analyze value.ts",
          },
        },
      ],
    });

    expect(renderText(report, { width: 80, color: false })).toContain(
      "SCAN INCOMPLETE\nA required check could not finish. Commit blocked.",
    );
    expect(renderText(report, { width: 80, color: false })).toContain(
      "Availability: blocks the commit until this check can finish",
    );
  });

  it("explains a non-blocking incomplete availability result", () => {
    const report = createReport({
      outcome: "pass",
      exitCode: 0,
      summary: {
        passed: 0,
        warnings: 0,
        failed: 0,
        incomplete: 1,
        findings: [],
      },
      checks: [
        {
          checkId: "vulnerabilities",
          status: "incomplete",
          incompleteDisposition: "warn",
          durationMs: 2,
          findings: [],
          error: {
            code: "OSV_UNAVAILABLE",
            message: "OSV is temporarily unavailable.",
          },
        },
      ],
    });

    const output = renderText(report, { width: 80, color: false });
    expect(output).toContain(
      "Availability: does not block the commit by itself",
    );
    expect(output).toContain("1 incomplete");
  });

  it("omits incomplete from visual outcome counts", () => {
    const report = createReport({
      outcome: "incomplete",
      exitCode: 2,
      summary: {
        passed: 3,
        warnings: 2,
        failed: 1,
        incomplete: 1,
        findings: [],
      },
    });

    const output = renderText(report, { width: 80, color: false });

    expect(output).toContain("3 passed · 2 warnings · 1 failed");
    expect(output).not.toContain("1 incomplete");
  });

  it("shows sorted sanitized attribution evidence only in verbose output", () => {
    const finding = createFinding({
      attribution: {
        kind: "range-overlap",
        staged: true,
        evidence: ["target-only:abc", "staged-range:src/value.ts:2-2"],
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

    expect(renderText(report, { width: 80, color: false })).not.toContain(
      "Attribution:",
    );
    expect(
      renderText(report, { width: 80, color: false, verbose: true }),
    ).toContain(
      "Attribution: range-overlap · staged-range:src/value.ts:2-2 · target-only:abc",
    );
  });
});
