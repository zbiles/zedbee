import { describe, expect, it } from "vitest";
import {
  CONFIGURABLE_CHECK_IDS,
  CONFIGURABLE_RULE_CHECK_IDS,
  isConfigurableRuleCheckId,
  managedSettingKeys,
} from "../../../src/core/configuration/settings-registry.js";
import { resolveConfig } from "../../../src/core/configuration/profiles.js";

describe("managed settings registry", () => {
  it("registers only the approved seven checks", () => {
    expect(CONFIGURABLE_CHECK_IDS).toEqual([
      "formatting",
      "lint",
      "cyclomaticComplexity",
      "readabilityComplexity",
      "duplication",
      "reactCorrectness",
      "reactAccessibility",
    ]);
    expect(managedSettingKeys("types")).toEqual([]);
    expect(managedSettingKeys("duplication")).toEqual([
      "minLines",
      "minTokens",
      "mode",
    ]);
    expect(CONFIGURABLE_RULE_CHECK_IDS).toEqual([
      "lint",
      "reactCorrectness",
      "reactAccessibility",
    ]);
    expect(isConfigurableRuleCheckId("lint")).toBe(true);
    expect(isConfigurableRuleCheckId("formatting")).toBe(false);
  });

  it("resolves explicit immutable managed defaults", () => {
    const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });

    expect(config.checks.formatting.settings).toMatchObject({
      printWidth: 80,
      tabWidth: 2,
      semi: true,
      singleQuote: false,
    });
    expect(config.checks.duplication).toMatchObject({
      threshold: 5,
      settings: { minLines: 5, minTokens: 50, mode: "mild" },
    });
    expect(Object.isFrozen(config.checks.formatting.settings)).toBe(true);
  });
});
