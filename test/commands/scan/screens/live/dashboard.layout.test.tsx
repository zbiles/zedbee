import { renderToString } from "ink";
import { render } from "ink-testing-library";
import { describe, expect, it } from "vitest";
import { LiveDashboard } from "../../../../../src/commands/scan/screens/live/dashboard.js";
import { pixelBeeWidth } from "../../../../../src/terminal/pixels/bee.js";
import { pixelWordmarkWidth } from "../../../../../src/terminal/pixels/wordmark.js";
import { events } from "./dashboard-fixture.js";

function maxLineWidth(frame: string): number {
  return Math.max(...frame.split("\n").map((line) => [...line].length));
}

describe("LiveDashboard", () => {
  it.each([20, 40, 60, 96, 120, 160])(
    "fits startup and long preparation labels at %i columns without animation or color",
    (width) => {
      for (const phase of [
        undefined,
        "baseline-inspection",
        "source-capture",
      ] as const) {
        const frame = renderToString(
          <LiveDashboard
            events={
              phase === undefined
                ? []
                : [
                    {
                      type: "scan-phase",
                      checkId: "zedbee",
                      target: ".",
                      phase,
                      timestamp: 1000,
                    },
                  ]
            }
            startedAt={1000}
            elapsedMs={55500}
            width={width}
            color={false}
            animations={false}
          />,
          { columns: width },
        );
        expect(maxLineWidth(frame)).toBeLessThanOrEqual(width);
        expect(frame).not.toContain("\u001b[");
        expect(frame).toContain("●");
      }
    },
  );

  it("uses compact shared height while centering the wordmark and aligned bee", () => {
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
    const lines = frame.split("\n");
    const outerTop = lines.findIndex((line) => line === ` ${"█".repeat(94)}`);
    const panelsTop = lines.findIndex(
      (line) => line.includes("┌") && line.match(/┌/gu)?.length === 2,
    );
    const wordmarkTop = lines.findIndex((line) => line.includes("▀▀▀▀█"));
    const wordmarkLeft = lines[wordmarkTop]!.indexOf("▀▀▀▀█");
    const wordmarkWidth = pixelWordmarkWidth(true);
    const beeLeft = wordmarkLeft + wordmarkWidth + 2;
    const beeWidth = pixelBeeWidth(true);
    const firstWing = lines.findIndex((line) => {
      const beeCells = line.slice(beeLeft, beeLeft + beeWidth);
      return /[▀▄█]/u.test(beeCells) && !/^█+$/u.test(beeCells);
    });
    const lastBeeRow = lines.findLastIndex(
      (line, index) =>
        index < panelsTop &&
        /[▀▄█]/u.test(line.slice(beeLeft, beeLeft + beeWidth)),
    );
    const brandMiddle = lines[wordmarkTop + 3]!;
    const outerLeft = lines[outerTop]!.indexOf("█");
    const outerRight = lines[outerTop]!.lastIndexOf("█");
    const groupLeft = wordmarkLeft;
    const groupRight = beeLeft + beeWidth - 1;

    expect(outerTop).toBe(2);
    expect(panelsTop).toBe(13);
    expect(wordmarkTop).toBe(5);
    expect(wordmarkTop - firstWing).toBe(0);
    expect(lastBeeRow - (wordmarkTop + 5)).toBe(0);
    expect(brandMiddle[beeLeft]).toMatch(/[▀▄█]/u);
    expect(
      Math.abs(groupLeft - outerLeft - (outerRight - groupRight)),
    ).toBeLessThanOrEqual(1);
  });

  it("preserves the full-size header rows and panel position at 130 columns", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={18}
        width={130}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;
    const lines = frame.split("\n");
    const panelsTop = lines.findIndex(
      (line) => line.includes("┌") && line.match(/┌/gu)?.length === 2,
    );
    const wordmarkTop = lines.findIndex((line) =>
      line.includes("██████████  ██████████"),
    );
    const wordmarkLeft = lines[wordmarkTop]!.indexOf("██████████");
    const wordmarkWidth = pixelWordmarkWidth(false);
    const wordmarkRows = lines
      .slice(0, panelsTop)
      .map((line) => line.slice(wordmarkLeft, wordmarkLeft + wordmarkWidth))
      .filter((line) => /█/u.test(line) && !/^█+$/u.test(line));

    expect(wordmarkTop).toBe(5);
    expect(wordmarkRows).toHaveLength(10);
    expect(panelsTop).toBe(18);
  });

  it("connects heading rules to both panel strokes and spans their full width", () => {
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
    const lines = frame.split("\n");
    const checksHeading = lines.findIndex(
      (line) => line.includes("CHECKS") && line.includes("ACTIVITY"),
    );
    const panelsTop = lines.find(
      (line) => line.includes("┌") && line.match(/┌/gu)?.length === 2,
    );
    const summaryHeading = lines.findIndex((line) => line.includes("SUMMARY"));
    const formattingRow = lines.findIndex((line) =>
      line.includes("Formatting"),
    );

    expect(checksHeading).toBeGreaterThanOrEqual(0);
    expect(panelsTop).toBeDefined();
    expect(
      lines[checksHeading]!.indexOf("CHECKS") - panelsTop!.indexOf("┌"),
    ).toBe(3);
    expect(lines[checksHeading + 1]!.match(/├─+┤/gu)).toHaveLength(2);
    expect(summaryHeading).toBeGreaterThanOrEqual(0);
    expect(lines[summaryHeading + 1]).toMatch(/├─+┤/u);
    expect(formattingRow).toBeGreaterThanOrEqual(0);
    expect(lines[formattingRow + 1]).toMatch(/├─+┤/u);
  });

  it("keeps the panel grid aligned inside the outer frame", () => {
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
    const lines = frame.split("\n");
    const outerTop = lines.find((line) => line === ` ${"█".repeat(94)}`);
    const panelsTop = lines.find(
      (line) => line.includes("┌") && line.match(/┌/gu)?.length === 2,
    );

    expect(outerTop).toBeDefined();
    expect(panelsTop).toBeDefined();
    expect(panelsTop!.indexOf("┌") - outerTop!.indexOf("█")).toBe(4);
  });

  it("uses visually equal horizontal and vertical panel gaps", () => {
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
    const lines = frame.split("\n");
    const panelsTop = lines.find((line) => /┐ {2}┌/u.test(line));
    const activityBottom = lines.findIndex(
      (line) => line.match(/└/gu)?.length === 1 && line.includes("┘"),
    );
    const summaryTop = lines.findIndex(
      (line, index) => index > activityBottom && line.includes("┌"),
    );

    expect(panelsTop).toBeDefined();
    expect(activityBottom).toBeGreaterThanOrEqual(0);
    expect(summaryTop - activityBottom).toBe(1);
  });

  it("uses a half-cell progress track as wide as the complete chip row", () => {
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
    const lines = frame.split("\n");
    const summaryHeading = lines.findIndex((line) => line.includes("SUMMARY"));
    const progressLine = lines.find(
      (line, index) => index > summaryHeading && line.includes("▄"),
    );

    expect(progressLine).toBeDefined();
    const chipLine = frame
      .split("\n")
      .find(
        (line) =>
          line.includes("pass") &&
          line.includes("warn") &&
          line.includes("fail"),
      )!;
    const progressStart = progressLine!.search(/[▄▂]/u);
    const progressEnd = Math.max(
      progressLine!.lastIndexOf("▄"),
      progressLine!.lastIndexOf("▂"),
    );

    expect(progressStart).toBe(chipLine.indexOf("["));
    expect(progressEnd).toBe(chipLine.lastIndexOf("]"));
    expect(progressLine).not.toContain("━");
    expect(progressLine!.slice(progressStart, progressEnd + 1)).not.toContain(
      "█",
    );
    expect("▄").not.toBe("▂");
  });

  it("places the Summary progress bar directly beneath its heading rule", () => {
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
    const lines = frame.split("\n");
    const summaryHeading = lines.findIndex((line) => line.includes("SUMMARY"));
    const progressRow = lines.findIndex(
      (line, index) => index > summaryHeading && /[▄▂]/u.test(line),
    );

    expect(summaryHeading).toBeGreaterThanOrEqual(0);
    expect(progressRow - summaryHeading).toBe(2);
  });

  it.each([88, 96, 120])(
    "aligns progress and vertically padded summary chips at width %i",
    (width) => {
      const frame = renderToString(
        <LiveDashboard
          events={events}
          startedAt={0}
          elapsedMs={2800}
          width={width}
          color={false}
          animations={false}
        />,
        { columns: width },
      );
      const lines = frame.split("\n");
      const summaryHeading = lines.findIndex((line) =>
        line.includes("SUMMARY"),
      );
      const progressRowIndex = lines.findIndex(
        (line, index) => index > summaryHeading && line.includes("▄"),
      );
      const progressRow = lines[progressRowIndex]!;
      const chipRowIndex = lines.findIndex(
        (line) =>
          line.includes("pass") &&
          line.includes("warn") &&
          line.includes("fail"),
      );
      const chipRow = lines[chipRowIndex]!;
      const chipBottomRow = lines[chipRowIndex + 1]!;
      const chipTopRow = lines[chipRowIndex - 4]!;
      const summaryBottom = lines.findIndex(
        (line, index) => index > chipRowIndex && line.lastIndexOf("┘") >= 0,
      );

      const groupFirst = chipRow.indexOf("[");
      const groupLast = chipRow.lastIndexOf("]");
      const progressFirst = progressRow.search(/[▄▂]/u);
      const progressLast = Math.max(
        progressRow.lastIndexOf("▄"),
        progressRow.lastIndexOf("▂"),
      );

      expect(progressFirst).toBe(groupFirst);
      expect(progressLast).toBe(groupLast);
      expect(chipRow.match(/\[/gu)).toHaveLength(3);
      expect(chipRow.match(/\]/gu)).toHaveLength(3);
      expect(chipRowIndex - progressRowIndex).toBe(6);
      expect(
        lines[progressRowIndex + 1]!.slice(groupFirst, groupLast + 1),
      ).toBe(" ".repeat(groupLast - groupFirst + 1));
      expect(summaryBottom - chipRowIndex).toBe(3);
      expect(chipTopRow.slice(groupFirst, groupLast + 1)).toMatch(
        /^\[\s+\] \[\s+\] \[\s+\]$/u,
      );
      expect(chipBottomRow.slice(groupFirst, groupLast + 1)).toMatch(
        /^\[\s+\] \[\s+\] \[\s+\]$/u,
      );
    },
  );

  it("moves regular elapsed time into the checks heading and out of summary", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={2800}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;
    const lines = frame.split("\n");
    const checksHeading = lines.find((line) => line.includes("CHECKS"));
    const summaryHeading = lines.findIndex((line) => line.includes("SUMMARY"));
    const summaryBottom = lines.findIndex(
      (line, index) => index > summaryHeading && line.includes("┘"),
    );
    const summary = lines.slice(summaryHeading, summaryBottom + 1).join("\n");

    expect(checksHeading).toContain("CHECKS (2.8s)");
    expect(summary).not.toContain("elapsed");
  });

  it("centers pixel counts and labels between blank rows in each summary chip", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={2800}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;
    const lines = frame.split("\n");
    const labelRow = lines.findIndex(
      (line) =>
        line.includes("pass") && line.includes("warn") && line.includes("fail"),
    );

    expect(labelRow).toBeGreaterThanOrEqual(4);
    expect(lines[labelRow - 4]).toMatch(/\[\s+\]\s+\[\s+\]\s+\[\s+\]/u);
    expect(lines[labelRow - 3]).toMatch(/▄█.*█▀█.*█▀█/u);
    expect(lines[labelRow - 2]).toMatch(/█.*█ █.*█ █/u);
    expect(lines[labelRow - 1]!.match(/▀▀▀/gu)).toHaveLength(3);
    expect(lines[labelRow + 1]).toMatch(/\[\s+\]\s+\[\s+\]\s+\[\s+\]/u);
  });

  it("anchors sparse activity at the bottom of its panel", () => {
    const frame = render(
      <LiveDashboard
        events={[
          {
            type: "check-running",
            checkId: "types",
            target: ".",
            timestamp: 0,
          },
        ]}
        startedAt={0}
        elapsedMs={100}
        width={96}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;
    const lines = frame.split("\n");
    const heading = lines.findIndex((line) => line.includes("ACTIVITY"));
    const activity = lines.findIndex((line) =>
      line.includes("TypeScript: checking…"),
    );

    expect(heading).toBeGreaterThanOrEqual(0);
    expect(activity - heading).toBeGreaterThanOrEqual(4);
  });

  it("stacks live panels at narrow widths without hiding state labels", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={18}
        width={60}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toContain("CHECKS");
    expect(frame).toContain("ACTIVITY");
    expect(frame).toContain("SUMMARY");
    expect(frame).toMatch(/TypeScript\s+running 0\.0s/u);
    expect(maxLineWidth(frame)).toBeLessThanOrEqual(60);
  });

  it("keeps every live row inside the padded outer frame", () => {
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
    const lines = frame.split("\n");
    const fullFrameRow = ` ${"█".repeat(94)}`;
    const outerTop = lines.findIndex((line) => line === fullFrameRow);
    const outerBottom = lines.findLastIndex((line) => line === fullFrameRow);
    const framedRows = lines.slice(outerTop + 1, outerBottom);

    expect(outerTop).toBeGreaterThanOrEqual(0);
    expect(outerBottom).toBeGreaterThan(outerTop);
    expect(framedRows).not.toHaveLength(0);
    expect(framedRows.every((line) => line.startsWith(" ██"))).toBe(true);
    expect(framedRows.filter((line) => !line.endsWith("██"))).toEqual([]);
  });

  it("keeps the live interface within a 40-column terminal", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={18}
        width={40}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(maxLineWidth(frame)).toBeLessThanOrEqual(40);
    expect(frame).toContain("CHECKS");
    expect(frame).toContain("SUMMARY");
  });

  it("uses a text brand and remains bounded at 20 columns", () => {
    const frame = render(
      <LiveDashboard
        events={events}
        startedAt={0}
        elapsedMs={18}
        width={20}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;

    expect(frame).toContain("ZEDBEE");
    expect(frame).toContain(" SWARM");
    const brandRows = frame
      .split("\n")
      .map((line, index) => ({ line, index }))
      .filter(({ line }) => line.includes("ZEDBEE") || line.includes(" SWARM"));
    expect(brandRows[1]!.index - brandRows[0]!.index).toBe(2);
    expect(maxLineWidth(frame)).toBeLessThanOrEqual(20);
  });

  it("preserves the complete centered status slot under narrow row pressure", () => {
    const frame = render(
      <LiveDashboard
        events={[
          {
            type: "check-completed",
            checkId: "reactAccessibility",
            target: ".",
            timestamp: 1,
            result: {
              checkId: "reactAccessibility",
              status: "skipped",
              durationMs: 0,
              findings: [],
              skipReason: "No React source files found.",
            },
          },
        ]}
        startedAt={0}
        elapsedMs={2800}
        width={20}
        color={false}
        animations={false}
      />,
    ).lastFrame()!;
    const checkRow = frame.split("\n").find((line) => line.includes("−"));

    expect(checkRow).toBeDefined();
    expect(checkRow).toContain("│   − R ");
    expect(maxLineWidth(frame)).toBeLessThanOrEqual(20);
  });

  it("shows elapsed beside Checks only when the complete heading fits", () => {
    const renderAt = (width: number) =>
      render(
        <LiveDashboard
          events={[]}
          startedAt={0}
          elapsedMs={2800}
          width={width}
          color={false}
          animations={false}
        />,
      ).lastFrame()!;
    const compact = renderAt(25);
    const roomy = renderAt(27);

    expect(compact).toContain("CHECKS");
    expect(compact).not.toContain("CHECKS (2.8s)");
    expect(roomy).toContain("CHECKS (2.8s)");
    expect(maxLineWidth(compact)).toBeLessThanOrEqual(25);
    expect(maxLineWidth(roomy)).toBeLessThanOrEqual(27);
  });
});
