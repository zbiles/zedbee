import { expect, it } from "vitest";

import { renderText } from "../../../../src/features/init/domain/presentation.js";

it("renders terminal control characters in project values as escaped text", () => {
  const proposal = {
    profile: "full",
    hook: "pre-commit",
    workflow: "none",
    hookActivation: {
      status: "ready",
      message: "Hook activation looks correct",
    },
    repositoryRoot: "/repo",
    detectedEnvironments: ["git"],
    recommendedChecks: [],
    vulnerabilityScanningAvailable: false,
    osvUnavailable: "warn",
    networkChecks: [],
    limitations: [],
    files: [],
    eslintEngine: "project",
    eslintConflicts: ["project eslint config: .eslintrc.json\u001b[31m"],
    formattingScope: "projects",
    formattingScopeRoots: ["/repo/pkg\u001b[31m"],
    formattingDetection: [
      {
        projectRoot: "/repo/pkg\u001b[31m",
        status: "already handled",
        executableConfig: false,
        configPaths: [],
      },
    ],
    cursorHooksStatus: {
      file: "/repo/.cursor/hooks.json",
      existingHooks: [],
      action: "unchanged",
    },
    agentInstructionsAction: "unchanged",
    warnings: [],
  } as unknown as Parameters<typeof renderText>[0];

  const rendered = renderText(proposal, false);

  expect(rendered).not.toContain("\u001b");
  expect(rendered).toContain("pkg\uFFFD[31m");
});
