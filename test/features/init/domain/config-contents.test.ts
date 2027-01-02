import { expect, it } from "vitest";
import {
  configContents,
  type ConfigSelection,
} from "#src/features/init/domain/config-contents.js";

const KEEP_EVERYTHING: ConfigSelection = {
  profile: "recommended",
  profileExplicit: false,
  checks: undefined,
  changedChecks: undefined,
  vulnerabilitiesEnabled: false,
  osvUnavailable: "block",
  formatting: undefined,
  schemaReference: undefined,
};

it("updates settings that start with a byte order mark", () => {
  const before = '\uFEFF{\n  "schemaVersion": 1,\n  "profile": "fast"\n}\n';
  const updated = configContents(before, KEEP_EVERYTHING);
  expect(updated).toContain('"schemaVersion": 2');
  expect(updated).toContain('"profile": "fast"');
});

it("refuses settings that are not an object", () => {
  expect(() => configContents("[]", KEEP_EVERYTHING)).toThrow(
    "because it is not a valid JSON object",
  );
});

it("refuses settings with a syntax error instead of guessing", () => {
  expect(() =>
    configContents('{"schemaVersion": 2, "profile": }', KEEP_EVERYTHING),
  ).toThrow("because it is not a valid JSON object");
});

/** The checks after choosing some of them for an existing configuration. */
function checksAfter(
  checks: Record<string, unknown>,
  selection: Partial<ConfigSelection>,
): unknown {
  const before = `${JSON.stringify({ schemaVersion: 2, checks })}\n`;
  const after = configContents(before, { ...KEEP_EVERYTHING, ...selection });
  return (JSON.parse(after) as { checks: unknown }).checks;
}

it.each([
  ["a warning", "warn", "warn"],
  ["a warning with options", { severity: "warn", when: "always" }, undefined],
  ["a check that was off", "off", "error"],
  [
    "a check that was off with options",
    { severity: "off", when: "always" },
    { severity: "error", when: "always" },
  ],
])("turns on %s", (_name, lint, expected) => {
  expect(
    checksAfter({ lint }, { checks: ["lint"], changedChecks: ["lint"] }),
  ).toEqual({ lint: expected ?? lint });
});

it("turns a check off without losing its options", () => {
  expect(
    checksAfter(
      { lint: { severity: "warn", when: "always" } },
      { checks: [], changedChecks: ["lint"] },
    ),
  ).toEqual({ lint: { severity: "off", when: "always" } });
});

it("rewrites only the checks whose choice changed", () => {
  expect(
    checksAfter({ types: "off" }, { checks: ["lint"], changedChecks: [] }),
  ).toEqual({ types: "off" });
});

it.each([
  ["error", { severity: "error", onUnavailable: "warn" }],
  [{ severity: "warn" }, { severity: "warn", onUnavailable: "warn" }],
])(
  "adds what to do offline to a vulnerability check set to %j",
  (vulnerabilities, expected) => {
    expect(
      checksAfter(
        { vulnerabilities },
        { vulnerabilitiesEnabled: true, osvUnavailable: "warn" },
      ),
    ).toEqual({ vulnerabilities: expected });
  },
);

it("keeps comments and ends the file with a line break", () => {
  const before = '{\n  // ours\n  "schemaVersion": 2\n}';
  const updated = configContents(before, KEEP_EVERYTHING);
  expect(updated).toContain("// ours");
  expect(updated.endsWith("}\n")).toBe(true);
});

it("renames settings from the first version instead of leaving them behind", () => {
  const before = JSON.stringify({
    schemaVersion: 1,
    pathExclusions: [{ files: ["dist/**"], reason: "Built files" }],
  });
  const updated = configContents(before, KEEP_EVERYTHING);
  expect(JSON.parse(updated)).toMatchObject({
    schemaVersion: 2,
    exclusions: [{ files: ["dist/**"], reason: "Built files" }],
  });
  expect(updated).not.toContain("pathExclusions");
});
