import { expect, it } from "vitest";
import { findingTool } from "../../../../../../src/features/scan/domain/report/sections/check-label.js";
import { renderText } from "../../../../../../src/features/scan/domain/report/formats/text.js";
import {
  createFinding,
  createReport,
} from "../../../../../helpers/scan-report.js";

it.each([
  ["formatting", "ruff-format", "src/a.py", "Ruff"],
  ["formatting", "prettier", "src/a.py", "Prettier"],
  ["lint", "F401", "src/a.py", "Ruff"],
  ["lint", "F401", "src/a.pyi", "Ruff"],
  ["lint", "no-undef", "src/a.py.ts", "ESLint"],
  ["structuralSecurity", "S307", "src/a.py", "Ruff"],
  ["cyclomaticComplexity", "C901", "src/a.py", "Ruff"],
  ["readabilityComplexity", "readability-complexity", "src/a.py", "Zedbee"],
  ["secrets", "token", "src/a.py", "Secretlint"],
  ["zedbee", "internal", "src/a.py", "Zedbee"],
])("credits %s %s in %s to %s", (check, rule, file, tool) => {
  const location = { file, startLine: 1 };
  expect(findingTool(createFinding({ check, rule, location }))).toBe(tool);
});

it("colors a Python finding like any other", () => {
  const finding = createFinding({
    rule: "ruff-format",
    location: { file: "src/a.py", startLine: 1 },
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
  expect(renderText(report, { width: 80, color: true })).toContain(
    "\u001b[38;5;231mRuff  ruff-format",
  );
});
