import { stripVTControlCharacters } from "node:util";
import type { InitProposal } from "../../../../src/features/init/contract/types.js";
import type { InitFileChange } from "../../../../src/shared/file-change.js";

export const proposal: InitProposal = {
  repositoryRoot: "/repo",
  profile: "recommended",
  hook: "raw",
  detectedEnvironments: ["javascript", "typescript"],
  recommendedChecks: ["formatting", "lint", "types"],
  vulnerabilityScanningAvailable: true,
  osvUnavailable: "block",
  networkChecks: [],
  limitations: [],
  hookActivation: {
    status: "active",
    message: "The proposed raw hook directly invokes Zedbee.",
  },
  files: [],
};

export const DEFAULT_TEST_ROWS = 120;

export function renderedLines(frame: string): readonly string[] {
  return stripVTControlCharacters(frame).split("\n");
}

export async function settleInput(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

export function fileChange(
  relativePath: string,
  before: string | null,
): InitFileChange {
  return {
    relativePath,
    before,
    after: "updated contents",
    beforeHash: before === null ? null : "before-hash",
    afterHash: "after-hash",
    diff: `DO NOT SHOW DIFF FOR ${relativePath}`,
    mode: 0o644,
  };
}
