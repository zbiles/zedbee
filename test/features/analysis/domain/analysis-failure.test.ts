import { expect, it } from "vitest";
import { ConfigError } from "../../../../src/core/configuration/config-error.js";
import { phaseFailure } from "../../../../src/features/analysis/domain/analysis-failure.js";

it("tells a project with earlier settings to rerun init", () => {
  const outdated = new ConfigError("CONFIG_OUTDATED", "Outdated.", "/repo");
  expect(phaseFailure(outdated, "configuration", "index")).toEqual({
    code: "CONFIG_OUTDATED",
    message:
      "This project's Zedbee settings were written for an earlier release.",
    remediation:
      "Run zedbee init to upgrade them, then stage the changes and scan again. Your choices are kept.",
  });
});
