import { expect, it } from "vitest";
import {
  configContents,
  type ConfigSelection,
} from "../../../../src/features/init/domain/config-contents.js";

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
