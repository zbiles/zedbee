import { expect, it } from "vitest";
import { comparePythonDiagnostics } from "../../src/checks/python/attribution.js";
import type { ChangeSet } from "../../src/git/change-set.js";
import type { Observation } from "../../src/findings/types.js";

const diagnostic = (line: number): Observation => ({
  check: "lint",
  rule: "F401",
  identity: "F401",
  severity: "error",
  message: "Unused import.",
  location: { file: "app.py", startLine: line, endLine: line },
});
it("does not attribute a preexisting diagnostic shifted by added lines", () => {
  const changes = {
    isEmpty: false,
    files: new Map([
      [
        "app.py",
        {
          path: "app.py",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ],
    ]),
  } as unknown as ChangeSet;
  const findings = comparePythonDiagnostics(
    [diagnostic(1)],
    [diagnostic(2)],
    { "app.py": "import x\n" },
    { "app.py": "# comment\nimport x\n" },
    changes,
  );
  expect(findings).toHaveLength(1);
  expect(findings[0]?.attribution.staged).toBe(false);
});

it("attributes a newly introduced diagnostic on an edited line", () => {
  const changes = {
    isEmpty: false,
    files: new Map([
      [
        "app.py",
        {
          path: "app.py",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ],
    ]),
  } as unknown as ChangeSet;
  const findings = comparePythonDiagnostics(
    [],
    [diagnostic(1)],
    { "app.py": "" },
    { "app.py": "import x\n" },
    changes,
  );
  expect(findings[0]?.attribution.staged).toBe(true);
});
