import { describe, expect, it } from "vitest";
import {
  managedRuleIds,
  validateManagedRuleConfiguration,
} from "../../../../src/core/configuration/checks/eslint-rules.js";

describe("managed React rule settings", () => {
  it("accepts bounded React correctness and Hooks rule overrides", () => {
    expect(() =>
      validateManagedRuleConfiguration("reactCorrectness", {
        "react/prop-types": "off",
        "react-hooks/rules-of-hooks": "error",
      }),
    ).not.toThrow();
  });

  it("accepts bounded React accessibility rule overrides", () => {
    expect(() =>
      validateManagedRuleConfiguration("reactAccessibility", {
        "jsx-a11y/no-autofocus": "off",
      }),
    ).not.toThrow();
  });

  it("rejects React correctness rules configured on accessibility", () => {
    expect(() =>
      validateManagedRuleConfiguration("reactAccessibility", {
        "react/prop-types": "warn",
      }),
    ).toThrow(/reactCorrectness/u);
  });

  it("rejects unknown prefixes instead of loading project plugins", () => {
    expect(() =>
      validateManagedRuleConfiguration("reactCorrectness", {
        "company/private-rule": "error",
      }),
    ).toThrow(/unsupported rule/u);
  });

  it("rejects rule identifiers containing control characters", () => {
    expect(() =>
      validateManagedRuleConfiguration("reactCorrectness", {
        "react/no-danger\u0000": "error",
      }),
    ).toThrow(/control character/u);
  });

  it("keeps correctness and accessibility rules apart", () => {
    const correctness = managedRuleIds("reactCorrectness");
    const accessibility = managedRuleIds("reactAccessibility");

    expect(correctness).toContain("react/prop-types");
    expect(correctness).toContain("react-hooks/rules-of-hooks");
    expect(correctness).not.toContain("jsx-a11y/no-autofocus");
    expect(accessibility).toContain("jsx-a11y/no-autofocus");
    expect(accessibility).not.toContain("react/prop-types");
  });
});
