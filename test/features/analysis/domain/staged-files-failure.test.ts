import { expect, it } from "vitest";
import { SettingsConflictError } from "../../../../src/core/configuration/settings-conflict.js";
import { stagedFilesFailure } from "../../../../src/features/analysis/domain/staged-files-failure.js";

it("repeats what is wrong with the settings", () => {
  expect(stagedFilesFailure(new SettingsConflictError("Pick one."))).toEqual({
    code: "CONFIG_INVALID",
    message: "Some settings cannot be used. Pick one.",
    remediation: "Correct .zedbeerc.jsonc, stage it, and try again.",
  });
});

it("leaves an unknown failure to the command", () => {
  expect(stagedFilesFailure(new TypeError("secret"))).toBeUndefined();
});
