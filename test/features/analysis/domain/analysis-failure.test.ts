import { expect, it } from "vitest";
import { ConfigError } from "#src/core/configuration/config-error.js";
import {
  SnapshotFileNameError,
  SnapshotNameClashError,
} from "#src/core/git/snapshot/path.js";
import { phaseFailure } from "#src/features/analysis/domain/analysis-failure.js";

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

it("names two files that this disk cannot hold together", () => {
  const clash = new SnapshotNameClashError("readme.md", "README.md");
  const failure = phaseFailure(clash, "snapshot-construction", "index");
  expect(failure.code).toBe("SNAPSHOT_CONSTRUCTION_FAILED");
  expect(failure.path).toBe("readme.md");
  expect(failure.message).toContain("both README.md and readme.md");
});

it.each([
  ["index", "Correct .zedbeerc.jsonc, stage it, and try again."],
  ["worktree", "Correct .zedbeerc.jsonc and try again."],
  ["base", "Correct .zedbeerc.jsonc, commit it, and try again."],
] as const)("says how a fix reaches the next %s scan", (mode, remediation) => {
  const invalid = new ConfigError(
    "CONFIG_INVALID",
    "Invalid.",
    "/repo/.zedbeerc.jsonc",
  );
  expect(phaseFailure(invalid, "configuration", mode).remediation).toBe(
    remediation,
  );
});

it("explains missing files in a partial clone", () => {
  for (const phase of ["change-discovery", "snapshot-construction"] as const)
    expect(phaseFailure(new Error(), phase, "base").remediation).toContain(
      "In a partial clone, first run git fetch --refetch --no-filter",
    );
});

it("names a file whose name cannot be read", () => {
  const unreadable = new SnapshotFileNameError("docs/caf\uFFFD.txt");
  const failure = phaseFailure(unreadable, "snapshot-construction", "index");
  expect(failure).toMatchObject({
    code: "INVALID_INDEX_PATH",
    path: "docs/caf\uFFFD.txt",
  });
  expect(failure.message).toContain("docs/caf\uFFFD.txt");
});
