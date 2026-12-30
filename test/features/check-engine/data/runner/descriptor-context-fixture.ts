import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { createFilePolicyResolver } from "../../../../../src/core/configuration/file-policy.js";
import type { CheckRunContext } from "../../../../../src/core/checks/contract/adapter.js";

export function context(): CheckRunContext {
  const config = resolveConfig({
    schemaVersion: 2,
    profile: "fast",
    overrides: [
      {
        files: ["src/*.js"],
        checks: { formatting: { settings: { semi: false } } },
      },
    ],
  });
  const changeSet = {
    files: new Map([
      [
        "src/a.js",
        {
          path: "src/a.js",
          previousPath: "old.js",
          status: "renamed" as const,
          addedRanges: [{ start: 2, end: 3 }],
        },
      ],
    ]),
    isEmpty: false,
    containsAddedLine: () => false,
  };
  const inspection = {
    snapshotRoot: "/snapshot",
    packageManager: "unknown" as const,
    lockfiles: [],
    workspaces: [],
  };
  return {
    repositoryRoot: "/repo",
    config,
    changeSet,
    policyForFile: createFilePolicyResolver(config, changeSet),
    signal: new AbortController().signal,
    target: { id: ".", kind: "repository", relativeRoot: "." },
    policy: config.checks.formatting,
    snapshots: {
      baselineDir: "/before",
      targetDir: "/after",
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: inspection,
    targetInspection: inspection,
  };
}
