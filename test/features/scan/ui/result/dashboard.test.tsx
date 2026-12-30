import { describe, expect, it } from "vitest";
import {
  createFinding,
  createMissingExportFinding,
  createReport,
  missingExportPath,
} from "../../../../helpers/scan-report.js";
import {
  reportPath,
  presentation,
  dashboard,
  expectOrder,
} from "./dashboard-fixture.js";

it("explains empty staged coverage in the automatic result", () => {
  const report = createReport({
    changedFileCount: 0,
    checks: [],
    summary: { passed: 0, warnings: 0, failed: 0, incomplete: 0, findings: [] },
  });
  const output = dashboard(report, presentation(), { width: 160 });
  expect(output).toContain("Committed content was not checked.");
  expect(output).toContain("scan --base HEAD~1");
  expect(output).toContain("pre-stack base");
});

describe("ScanResultDashboard", () => {
  it.each([40, 80])(
    "identifies the blocker in the %s-column verdict",
    (width) => {
      const blocker = createMissingExportFinding();
      const secondBlocker = createFinding({ id: "other", rule: "other-rule" });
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
      const output = dashboard(
        report,
        presentation({
          findings: [blocker],
          totalFindingCount: 3,
          abbreviated: true,
        }),
        { width },
      );
      const verdict = output.split("SCAN RESULT")[1]!;
      const compact = verdict.replace(/[│█\s]/gu, "");
      expect(verdict).toContain("COMMIT BLOCKED");
      expect(verdict).toContain("TypeScript");
      expect(verdict).toContain("typescript/TS2305");
      expect(compact).toContain(missingExportPath + ":6:10");
      expect(verdict).toContain("other-rule");
    },
  );

  it("renders committed source identity and empty-base copy", () => {
    const output = dashboard(
      createReport({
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
      }),
    );

    expect(output).toContain("No committed changes. Scan passed.");
    expect(output).toContain(
      "Committed changes · base origin/main · aaaaaaaaaaaa..bbbbbbbbbbbb",
    );
    expect(output).not.toMatch(/staged/iu);
  });

  it("keeps generated managed-fix guidance out of the closing next-steps panel", () => {
    const finding = createFinding({
      id: "fixable",
      check: "lint",
      automaticFix: {
        available: true,
        command: ["npx", "--no-install", "zedbee", "fix", "lint"],
        scope: "finding",
        writes: "working-tree",
        stagesChanges: false,
      },
    });
    const secondFinding = { ...finding, id: "fixable-two" };
    const output = dashboard(
      createReport({
        summary: {
          passed: 0,
          warnings: 0,
          failed: 2,
          incomplete: 0,
          findings: [finding, secondFinding],
        },
        presentationPolicy: {
          terminalFindingLimit: "all",
          temporaryReportMaxAge: "24h",
          persistSourceExcerpts: false,
          agentGuidance: { opening: "", nextStep: "Apply a managed fix." },
        },
      }),
      presentation({
        findings: [finding, secondFinding],
        totalFindingCount: 2,
      }),
    );

    expect(output).toContain("AGENT NEXT STEP");
    expect(output).toContain("Apply a managed fix.");
    expect(output).toContain("COMPLETE REPORT");
    expect(output).not.toContain(
      "Managed fix commands write the working tree; they do not stage changes.",
    );
    expect(output).not.toContain("npx --no-install zedbee fix lint");
  });

  it.each([{ automatic: false }, { reportStatus: "not-requested" as const }])(
    "omits the next-steps panel when no closing callouts are requested: %j",
    (overrides) => {
      const output = dashboard(createReport(), presentation(overrides));
      expect(output).toContain("SCAN RESULT");
      expect(output).not.toContain("NEXT STEPS");
      expect(output).not.toContain("AGENT NEXT STEP");
      expect(output).not.toContain("COMPLETE REPORT");
    },
  );

  it("separates blocking and warning findings while retaining finding detail", () => {
    const blocking = createFinding({
      id: "blocking",
      rule: "no-unsafe-call",
      sourceExcerpt: {
        line: 2,
        text: "unsafeCall()",
        redacted: false,
        truncated: false,
      },
    });
    const warning = createFinding({
      id: "warning",
      severity: "warning",
      rule: "prefer-const",
    });
    const hidden = createFinding({ id: "hidden", rule: "hidden-rule" });
    const output = dashboard(
      createReport({
        outcome: "blocked",
        exitCode: 1,
        summary: {
          passed: 0,
          warnings: 1,
          failed: 2,
          incomplete: 0,
          findings: [blocking, warning, hidden],
        },
      }),
      presentation({
        findings: [blocking, warning],
        totalFindingCount: 3,
        abbreviated: true,
      }),
    );

    expectOrder(output, ["BLOCKING FINDINGS", "WARNINGS", "SCAN RESULT"]);
    expect(output.match(/BLOCKING FINDINGS/gu)).toHaveLength(1);
    expect(output.match(/WARNINGS/gu)).toHaveLength(1);
    expect(output).toContain("Prettier  no-unsafe-call");
    expect(output).toContain("src/value.ts:2");
    expect(output).toContain("2 │ unsafeCall()");
    expect(output).toContain(
      "Issue: Staged code does not match the managed format.",
    );
    expect(output).toContain(
      "Fix: Format the staged lines, then stage the result.",
    );
    expect(output).toContain("Prettier  prefer-const");
    expect(output.replace(/\s+/gu, " ")).toContain(
      "1 more blocking finding: formatting / hidden-rule.",
    );
  });

  it("shows cleanup warning paths while retaining a valid report path", () => {
    const warningPath = "/private/tmp/zedbee-reports/hash/expired-report.json";
    const output = dashboard(
      createReport(),
      presentation({
        warnings: [
          {
            code: "TEMP_REPORT_CLEANUP_FAILED",
            message: "An expired report could not be removed.",
            path: warningPath,
          },
        ],
      }),
    );

    expect(output).toContain("REPORT WARNINGS");
    expect(output).toContain("Path:");
    expect(output).toContain("expired-report.json");
    expect(output).not.toContain("complete.json");
  });

  it("shows every selected finding when the report is unavailable without inventing a path", () => {
    const first = createFinding({ id: "first", rule: "first-rule" });
    const second = createFinding({ id: "second", rule: "second-rule" });
    const output = dashboard(
      createReport({
        outcome: "blocked",
        exitCode: 1,
        summary: {
          passed: 0,
          warnings: 0,
          failed: 2,
          incomplete: 0,
          findings: [first, second],
        },
      }),
      {
        automatic: true,
        reportStatus: "unavailable",
        findings: [first, second],
        totalFindingCount: 2,
        abbreviated: false,
        completeOutputFallback: true,
        warnings: [
          {
            code: "TEMP_REPORT_WRITE_FAILED",
            message: "The temporary report could not be written.",
          },
        ],
      },
    );

    expect(output.match(/REPORT UNAVAILABLE/gu)).toHaveLength(2);
    expectOrder(output, [
      "REPORT UNAVAILABLE",
      "SCAN RESULT",
      "NEXT STEPS",
      "REPORT UNAVAILABLE",
    ]);
    const closing = output.slice(output.indexOf("NEXT STEPS"));
    expect(closing).toContain(
      "The terminal output is the complete source of truth.",
    );
    expect(closing).not.toContain("AGENT NEXT STEP");
    expect(closing).not.toContain("COMPLETE REPORT");
    expect(output).toContain("first-rule");
    expect(output).toContain("second-rule");
    expect(output).not.toContain("complete.json");
    expect(output).not.toContain("Full report:");
  });

  it("omits blank opening and next-step headings independently", () => {
    const openingBlank = dashboard(
      createReport({
        presentationPolicy: {
          terminalFindingLimit: 25,
          temporaryReportMaxAge: "24h",
          persistSourceExcerpts: false,
          agentGuidance: { opening: "", nextStep: "Resolve the result." },
        },
      }),
    );
    const nextStepBlank = dashboard(
      createReport({
        presentationPolicy: {
          terminalFindingLimit: 25,
          temporaryReportMaxAge: "24h",
          persistSourceExcerpts: false,
          agentGuidance: { opening: "Read the result.", nextStep: "" },
        },
      }),
    );

    expect(openingBlank).not.toContain("AGENT GUIDANCE");
    expect(openingBlank).toContain("AGENT NEXT STEP");
    expect(nextStepBlank).toContain("AGENT GUIDANCE");
    expect(nextStepBlank).not.toContain("AGENT NEXT STEP");
    expectOrder(nextStepBlank, [
      "SCAN RESULT",
      "NEXT STEPS",
      "COMPLETE REPORT",
    ]);
    expect(openingBlank.match(/COMPLETE REPORT/gu)).toHaveLength(1);
    expect(nextStepBlank.match(/COMPLETE REPORT/gu)).toHaveLength(1);
  });
});

it("keeps omitted independent security groups visible when a tiny preview is full", async () => {
  const { prepareTerminalPresentation } =
    await import("../../../../../src/features/scan/domain/report/presentation.js");
  const missing = createFinding({
    id: "missing",
    check: "types",
    rule: "typescript/TS2307",
  });
  const secret = createFinding({
    id: "secret",
    check: "secrets",
    rule: "token",
  });
  const all = [secret, missing];
  const report = createReport({
    outcome: "blocked",
    exitCode: 1,
    summary: {
      passed: 0,
      failed: 2,
      incomplete: 0,
      warnings: 0,
      findings: all,
    },
  });
  const shown = await prepareTerminalPresentation(
    {
      ...report,
      presentationPolicy: {
        ...report.presentationPolicy,
        terminalFindingLimit: 1,
      },
    },
    {
      requestedFormat: "auto",
      selectedFormat: "ink",
      store: { maintain: async () => ({ reportPath, warnings: [] }) },
    },
  );
  const output = dashboard(report, shown).replace(/\s+/gu, " ");
  expect(shown.findings.map((f) => f.id)).toEqual(["missing"]);
  expect(output).toContain("1 more blocking finding: secrets / token.");
  expect(output).toContain("Complete details are in the full report.");
  expect(output).toContain("Showing 1 of 2 findings.");
});

it.each([
  ["clean", "", "No findings require action."],
  ["warning", "", "Review warnings separately."],
  ["incomplete", "", "Resolve any incomplete checks."],
  ["skipped", "", "no configured checks ran."],
  ["custom", "Keep my custom instruction.", "Keep my custom instruction."],
  ["blank", "", ""],
] as const)(
  "preserves configured %s guidance in text and Ink",
  async (kind, custom, expected) => {
    const { RECOMMENDED_AGENT_GUIDANCE } =
      await import("../../../../../src/core/configuration/agent-guidance.js");
    const { renderText } =
      await import("../../../../../src/features/scan/domain/report/formats/text.js");
    const base = createReport();
    const report = {
      ...base,
      checks:
        kind === "skipped"
          ? [
              {
                checkId: "types",
                status: "skipped" as const,
                durationMs: 0,
                findings: [],
              },
            ]
          : base.checks,
      summary: {
        ...base.summary,
        warnings: kind === "warning" ? 1 : 0,
        incomplete: kind === "incomplete" ? 1 : 0,
      },
      presentationPolicy: {
        ...base.presentationPolicy,
        agentGuidance: {
          opening: "",
          nextStep: ["custom", "blank"].includes(kind)
            ? custom
            : "Fix every blocking finding, review warnings separately, and resolve any incomplete checks. Stage any changes and run Zedbee again. Do not bypass the pre-commit hook.",
        },
      },
    };
    expect(RECOMMENDED_AGENT_GUIDANCE.nextStep).toBe(
      "Fix every blocking finding, review warnings separately, and resolve any incomplete checks. Stage any changes and run Zedbee again. Do not bypass the pre-commit hook.",
    );
    for (const output of [
      dashboard(report),
      renderText(report, {
        width: 120,
        color: false,
        presentation: presentation(),
      }),
    ]) {
      const text = output.replace(/\s+/gu, " ");
      if (expected) expect(text).toContain(expected);
      else expect(text).not.toContain("AGENT NEXT STEP");
      expect(text).not.toContain("Fix every blocking finding");
    }
  },
);
