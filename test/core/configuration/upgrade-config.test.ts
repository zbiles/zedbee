import { expect, it } from "vitest";
import { ConfigError } from "../../../src/core/configuration/config-error.js";
import { parseConfigSource } from "../../../src/core/configuration/parse-config.js";
import { upgradeConfigSource } from "../../../src/core/configuration/upgrade-config.js";

const outdated = `{
  // Our settings
  "schemaVersion": 1,
  "profile": "fast",
  "pathExclusions": [
    // Generated
    { "files": ["gen/**"], "checks": ["lint"], "reason": "generated" },
  ],
  "reporting": { "diagnosticMessages": "source-free", "sourceExcerpts": "never" },
  "resources": {
    "git": { "softTimeout": "5s", "hardTimeout": "20s", "outputLimitBytes": 1024 }, // slow disk
  },
}
`;

it("renames version 1 settings in place", () => {
  const upgraded = upgradeConfigSource(outdated);
  expect(parseConfigSource(upgraded, ".zedbeerc.jsonc")).toMatchObject({
    schemaVersion: 2,
    profile: "fast",
    exclusions: [{ files: ["gen/**"], checks: ["lint"], reason: "generated" }],
    reporting: { messages: "source-free", source: "never" },
    git: { warnAfter: "5s", timeout: "20s", maxOutputBytes: 1024 },
  });
  expect(upgraded).toContain("// Our settings");
  expect(upgraded).toContain("// Generated");
  expect(upgradeConfigSource(upgraded)).toBe(upgraded);
});

it("leaves settings it cannot place for validation to name", () => {
  const upgraded = upgradeConfigSource(
    '{"schemaVersion":1,"resources":{"cpu":2}}',
  );
  expect(() => parseConfigSource(upgraded, ".zedbeerc.jsonc")).toThrow(
    ConfigError,
  );
});

it("points outdated settings at init", () => {
  expect(() => parseConfigSource(outdated, ".zedbeerc.jsonc")).toThrow(
    expect.objectContaining({
      code: "CONFIG_OUTDATED",
      message: expect.stringContaining("zedbee init"),
    }),
  );
});

it("keeps every comment around the unwrapped Git settings", () => {
  const upgraded = upgradeConfigSource(`{
  "schemaVersion": 1,
  // before resources
  "resources": {
    // why we raised this, really
    "git": { "softTimeout": "5s" }, // slow disk
    // after git
  },
  "profile": "fast"
}
`);
  expect(parseConfigSource(upgraded, ".zedbeerc.jsonc")).toMatchObject({
    profile: "fast",
    git: { warnAfter: "5s" },
  });
  for (const comment of [
    "before resources",
    "why we raised this, really",
    "slow disk",
    "after git",
  ])
    expect(upgraded).toContain(`// ${comment}`);
});
