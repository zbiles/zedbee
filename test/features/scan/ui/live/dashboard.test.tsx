import { renderToString } from "ink";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import type { ScanEvent } from "../../../../../src/features/check-engine/domain/dispatch/events.js";
import { findingCheckLabel } from "../../../../../src/features/scan/domain/report/sections/check-label.js";
import { checkLabel } from "../../../../../src/core/catalog/check-label.js";
import { LiveDashboard } from "../../../../../src/features/scan/ui/live/dashboard.js";
import { createFinding } from "../../../../helpers/scan-report.js";
import { events } from "./dashboard-fixture.js";

describe("LiveDashboard", () => {
  it("shows the duration of a similar previous scan in live activity", () => {
    const frame = renderToString(
      <LiveDashboard
        events={[
          {
            type: "scan-timing-history",
            checkId: "zedbee",
            target: ".",
            timestamp: 1,
            durationMs: 12_000,
          },
        ]}
        startedAt={0}
        elapsedMs={2000}
        width={160}
        color={false}
        animations={false}
      />,
      { columns: 160 },
    );
    expect(frame).toMatch(/similar previous scan.*12s/i);
  });

  it("keeps friendly live labels separate from final engine labels", () => {
    expect(checkLabel("formatting")).toBe("Formatting");
    expect(checkLabel("lint")).toBe("Lint");
    expect(checkLabel("secrets")).toBe("Secrets");
    expect(checkLabel("vulnerabilities")).toBe("Vulnerabilities");
    expect(findingCheckLabel("formatting")).toBe("Prettier");
    expect(findingCheckLabel("lint")).toBe("ESLint");
    expect(findingCheckLabel("cyclomaticComplexity")).toBe("ESLint");
    expect(findingCheckLabel("readabilityComplexity")).toBe("ESLint");
    expect(findingCheckLabel("secrets")).toBe("Secretlint");
    expect(findingCheckLabel("vulnerabilities")).toBe("OSV");
  });

  it("shows labeled queued, running, and completed states plus recent activity", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={18}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toContain("▀▀▀▀█ █▀▀▀▀");
    expect(frame).toContain("CHECKS");
    expect(frame).toContain("ACTIVITY");
    expect(frame).toContain("SUMMARY");
    expect(frame).toContain("Formatting");
    expect(frame).toMatch(/Formatting\s+pass/u);
    expect(frame).toContain("TypeScript");
    expect(frame).toMatch(/TypeScript\s+running 0\.0s/u);
    expect(frame).toContain("Secrets");
    expect(frame).toMatch(/Secrets\s+queued/u);
    expect(frame).toContain("pass");
    expect(frame).toContain("warn");
    expect(frame).toContain("fail");
    expect(frame).toContain("Formatting: passed");
  });

  it("centers each terminal status glyph in the same three-cell slot", () => {
    const statusEvents: ScanEvent[] = [
      {
        type: "check-completed",
        checkId: "formatting",
        target: ".",
        timestamp: 1,
        result: {
          checkId: "formatting",
          status: "completed",
          durationMs: 1,
          findings: [],
        },
      },
      {
        type: "check-completed",
        checkId: "lint",
        target: ".",
        timestamp: 2,
        result: {
          checkId: "lint",
          status: "completed",
          durationMs: 1,
          findings: [createFinding({ severity: "warning" })],
        },
      },
      {
        type: "check-completed",
        checkId: "types",
        target: ".",
        timestamp: 3,
        result: {
          checkId: "types",
          status: "completed",
          durationMs: 1,
          findings: [createFinding({ severity: "error" })],
        },
      },
      {
        type: "check-completed",
        checkId: "secrets",
        target: ".",
        timestamp: 4,
        result: {
          checkId: "secrets",
          status: "incomplete",
          durationMs: 1,
          findings: [],
        },
      },
      {
        type: "check-completed",
        checkId: "reactAccessibility",
        target: ".",
        timestamp: 5,
        result: {
          checkId: "reactAccessibility",
          status: "skipped",
          durationMs: 1,
          findings: [],
          skipReason: "No React source files found.",
        },
      },
    ];
    const frame = render(
      <LiveDashboard
        events={statusEvents}
        startedAt={0}
        elapsedMs={5}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;
    const lines = frame.split("\n");
    const panelsTop = lines.find(
      (line) => line.includes("┌") && line.match(/┌/gu)?.length === 2,
    );
    const checksStroke = panelsTop!.indexOf("┌");
    const activityStroke = panelsTop!.lastIndexOf("┌");
    const rows = [
      ["Formatting", "✓", "pass"],
      ["Lint", "!", "warn"],
      ["TypeScript", "×", "fail"],
      ["Secrets", "!", "incomplete"],
      ["React accessibility", "−", "skipped"],
    ] as const;

    expect(panelsTop).toBeDefined();
    for (const [label, glyph, status] of rows) {
      const row = lines.find((line) => {
        const checksCells = line.slice(checksStroke, activityStroke);
        return (
          checksCells.includes(label) &&
          new RegExp(`\\s${status}\\s+│`, "u").test(checksCells)
        );
      });
      expect(row).toBeDefined();
      expect(row!.slice(checksStroke + 3, checksStroke + 6)).toBe(` ${glyph} `);
      expect(row).toMatch(new RegExp(`${status}\\s*│`, "u"));
    }
    expect(frame).not.toContain("⚠");
  });

  it("tracks and displays separate targets for the same check", () => {
    const targetEvents: ScanEvent[] = [
      {
        type: "check-queued",
        checkId: "types",
        target: "apps/web",
        timestamp: 1,
      },
      {
        type: "check-running",
        checkId: "types",
        target: "apps/web",
        timestamp: 2,
      },
      {
        type: "check-queued",
        checkId: "types",
        target: "packages/core",
        timestamp: 3,
      },
      {
        type: "check-running",
        checkId: "types",
        target: "packages/core",
        timestamp: 4,
      },
    ];

    const frame = render(
      <LiveDashboard
        events={targetEvents}
        startedAt={0}
        elapsedMs={18}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toContain("TypeScript · apps/web");
    expect(frame).toContain("TypeScript · packages/core");
    expect(frame).toContain("pass");
    expect(frame.match(/checking…/g)).toHaveLength(2);
  });

  it("animates the running check and reports its live duration", () => {
    const runningEvents: ScanEvent[] = [
      {
        type: "check-queued",
        checkId: "types",
        target: ".",
        timestamp: 10,
      },
      {
        type: "check-running",
        checkId: "types",
        target: ".",
        timestamp: 20,
      },
    ];
    const frameAt100 = render(
      <LiveDashboard
        events={runningEvents}
        startedAt={0}
        elapsedMs={100}
        width={96}
        color={false}
        animations
      />,
    ).lastFrame()!;
    const frameAt180 = render(
      <LiveDashboard
        events={runningEvents}
        startedAt={0}
        elapsedMs={180}
        width={96}
        color={false}
        animations
      />,
    ).lastFrame()!;
    const spinnerAt100 = /([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]).*TypeScript.*0\.1s/u;
    const spinnerAt180 = /([⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]).*TypeScript.*0\.2s/u;

    expect(frameAt100).toMatch(spinnerAt100);
    expect(frameAt180).toMatch(spinnerAt180);
    expect(frameAt100.match(spinnerAt100)?.[1]).not.toBe(
      frameAt180.match(spinnerAt180)?.[1],
    );
  });

  it("keeps incomplete checks distinct from warnings in the live summary", () => {
    const incompleteEvents: ScanEvent[] = [
      {
        type: "check-queued",
        checkId: "secrets",
        target: ".",
        timestamp: 1,
      },
      {
        type: "check-running",
        checkId: "secrets",
        target: ".",
        timestamp: 2,
      },
      {
        type: "check-completed",
        checkId: "secrets",
        target: ".",
        timestamp: 3,
        result: {
          checkId: "secrets",
          status: "incomplete",
          durationMs: 1,
          findings: [],
        },
      },
    ];
    const frame = render(
      <LiveDashboard
        events={incompleteEvents}
        startedAt={0}
        elapsedMs={3}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toMatch(/Secrets\s+incomplete/u);
    expect(frame).toContain("warn");
    expect(frame).not.toContain("1 incomplete");
  });

  it("renders skipped checks neutrally and excludes them from outcome counters", () => {
    const skippedEvents: ScanEvent[] = [
      {
        type: "check-queued",
        checkId: "reactAccessibility",
        target: ".",
        timestamp: 1,
      },
      {
        type: "check-completed",
        checkId: "reactAccessibility",
        target: ".",
        timestamp: 2,
        result: {
          checkId: "reactAccessibility",
          status: "skipped",
          durationMs: 0,
          findings: [],
          skipReason: "No React source files found.",
        },
      },
    ];
    const frame = render(
      <LiveDashboard
        events={skippedEvents}
        startedAt={0}
        elapsedMs={2}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toMatch(/React accessibility\s+skipped/u);
    expect(frame).toContain("React accessibility: skipped");
    expect(frame).toContain("pass");
  });

  it("reports blocking and warning findings separately in activity", () => {
    const mixedEvents: ScanEvent[] = [
      {
        type: "check-completed",
        checkId: "lint",
        target: ".",
        timestamp: 2,
        result: {
          checkId: "lint",
          status: "completed",
          durationMs: 1,
          findings: [
            createFinding({ severity: "error" }),
            createFinding({ id: "finding-2", severity: "warning" }),
          ],
        },
      },
    ];
    const frame = render(
      <LiveDashboard
        events={mixedEvents}
        startedAt={0}
        elapsedMs={2}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toContain("Lint: 1 blocking · 1 warning");
  });
});
