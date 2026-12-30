import { render } from "ink-testing-library";
import { expect } from "vitest";
import type { TerminalPresentation } from "../../../../../src/features/reports/domain/presentation.js";
import { ScanResultDashboard } from "../../../../../src/commands/scan/screens/result/dashboard.js";
import { createReport } from "../../../../helpers/scan-report.js";

export const reportPath = "/private/tmp/zedbee-reports/hash/complete.json";

export function presentation(
  overrides: Partial<TerminalPresentation> = {},
): TerminalPresentation {
  return {
    automatic: true,
    reportStatus: "available",
    findings: [],
    totalFindingCount: 0,
    abbreviated: false,
    reportPath,
    maximumAge: "24h",
    warnings: [],
    ...overrides,
  };
}

export function dashboard(
  report = createReport(),
  shown = presentation(),
  options: { width?: number; color?: boolean } = {},
): string {
  return render(
    <ScanResultDashboard
      report={report}
      presentation={shown}
      width={options.width ?? 120}
      color={options.color ?? false}
    />,
  ).lastFrame()!;
}

export function expectOrder(output: string, headings: readonly string[]): void {
  let previous = -1;
  for (const heading of headings) {
    const current = output.indexOf(heading, previous + 1);
    expect(current, `${heading} follows the previous section`).toBeGreaterThan(
      previous,
    );
    previous = current;
  }
}
