import { describe, expect, it } from "vitest";
import { useStaticDashboard as staticDashboardSelected } from "../../../../src/features/reports/domain/static-dashboard.js";

function terminal(env: Readonly<Record<string, string | undefined>>) {
  return { stdoutIsTTY: true, width: 120, env };
}

describe("useStaticDashboard", () => {
  it("treats false CI values as an ordinary terminal", () => {
    for (const value of ["", "0", "false", "no", "off"]) {
      expect(staticDashboardSelected("auto", terminal({ CI: value }))).toBe(
        true,
      );
    }
  });

  it("uses text output for screen readers", () => {
    expect(
      staticDashboardSelected("auto", terminal({ INK_SCREEN_READER: "true" })),
    ).toBe(false);
  });

  it("uses text output in CI and for explicit formats", () => {
    expect(staticDashboardSelected("auto", terminal({ CI: "true" }))).toBe(
      false,
    );
    expect(staticDashboardSelected("text", terminal({}))).toBe(false);
  });
});
