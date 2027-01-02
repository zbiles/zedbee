import { describe, expect, it } from "vitest";
import { createFilePolicyResolver } from "../../../../src/core/configuration/file-policy.js";
import type { ResolvedConfig } from "../../../../src/core/configuration/resolved-config.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { SnapshotPair } from "../../../../src/core/git/snapshot/pair.js";
import { inspectUnsupportedEntries } from "../../../../src/features/analysis/domain/unsupported-inputs.js";
import {
  runScan,
  config,
  emptyChangeSet,
  addedChangeSet,
  passing,
  dependencies,
} from "./run-scan-fixture.js";

function configWithLintEnabledOnlyFor(
  files: readonly string[],
): ResolvedConfig {
  return resolveConfig({
    schemaVersion: 2,
    profile: "fast",
    checks: {
      formatting: "off",
      lint: "off",
      types: "off",
      cyclomaticComplexity: "off",
      readabilityComplexity: "off",
      structuralSecurity: "off",
      secrets: "off",
      duplication: "off",
      dependencyArchitecture: "off",
      deadCode: "off",
      reactCorrectness: "off",
      reactAccessibility: "off",
      vulnerabilities: "off",
    },
    overrides: [{ files: [...files], checks: { lint: "error" } }],
  });
}

function snapshotsWithUnsupported(path: string, kind: "binary"): SnapshotPair {
  return {
    baselineDir: "/tmp/baseline",
    targetDir: "/tmp/target",
    baselineRef: "HEAD",
    targetRef: "index",
    unsupportedEntries: [{ path, kind }],
    cleanup: async () => undefined,
  };
}

function configWithRootLintDisabledForSource(): ResolvedConfig {
  return resolveConfig({
    schemaVersion: 2,
    profile: "fast",
    checks: {
      formatting: "off",
      lint: "error",
      types: "off",
      cyclomaticComplexity: "off",
      readabilityComplexity: "off",
      structuralSecurity: "off",
      secrets: "off",
      duplication: "off",
      dependencyArchitecture: "off",
      deadCode: "off",
      reactCorrectness: "off",
      reactAccessibility: "off",
      vulnerabilities: "off",
    },
    overrides: [
      { files: ["src/**"], checks: { lint: "off" } },
      { files: ["src/other.ts"], checks: { types: "error" } },
    ],
  });
}

describe("runScan", () => {
  it("uses the effective target policy for unsupported inputs", () => {
    const changeSet = addedChangeSet("src/matched.ts", "src/other.ts");
    const changedPaths = new Set(changeSet.files.keys());
    const policyForFile = createFilePolicyResolver(
      configWithRootLintDisabledForSource(),
      changeSet,
    );
    const entries = [
      { path: "src/matched.ts", kind: "binary" },
      { path: "src/other.ts", kind: "binary" },
    ] as const;

    expect(
      inspectUnsupportedEntries([entries[0]], {
        changedPaths,
        policyForFile,
        mode: "index",
      }).failures,
    ).toEqual([]);
    expect(
      inspectUnsupportedEntries(entries, {
        changedPaths,
        policyForFile,
        mode: "index",
      }).failures,
    ).toMatchObject([
      { code: "UNSUPPORTED_BINARY_INPUT", path: "src/other.ts" },
    ]);
  });

  it("limits unsupported-input preparation to the selected fix check", () => {
    const changeSet = addedChangeSet("src/binary.mjs", "README.md");
    const policyForFile = createFilePolicyResolver(config, changeSet);
    const entries = [
      { path: "src/binary.mjs", kind: "binary" },
      { path: "README.md", kind: "binary" },
    ] as const;
    const selected = new Set(changeSet.files.keys());
    expect(
      inspectUnsupportedEntries(entries, {
        changedPaths: selected,
        policyForFile,
        mode: "index",
        checkIds: ["formatting"],
      }).failures,
    ).toMatchObject([{ path: "README.md" }]);
    expect(
      inspectUnsupportedEntries(entries, {
        changedPaths: selected,
        policyForFile,
        mode: "index",
        checkIds: ["lint"],
      }).failures,
    ).toMatchObject([{ path: "src/binary.mjs" }]);
  });

  it("uses source-specific unsupported-input remediation", () => {
    const changeSet = addedChangeSet("src/binary.ts");
    const changedPaths = new Set(changeSet.files.keys());
    const policyForFile = createFilePolicyResolver(config, changeSet);
    const entries = [{ path: "src/binary.ts", kind: "binary" }] as const;

    const {
      failures: [indexFailure],
    } = inspectUnsupportedEntries(entries, {
      changedPaths,
      policyForFile,
      mode: "index",
    });
    const {
      failures: [baseFailure],
    } = inspectUnsupportedEntries(entries, {
      changedPaths,
      policyForFile,
      mode: "base",
    });

    expect(indexFailure).toMatchObject({
      message:
        "Zedbee cannot analyze this staged binary file with the enabled checks.",
      remediation: expect.stringContaining(
        "Stage valid text at this path or remove it from the staged change, then rerun the scan.",
      ) as string,
    });
    expect(baseFailure).toMatchObject({
      message:
        "Zedbee cannot analyze this binary file in the committed target with the enabled checks.",
      remediation: expect.stringContaining(
        "Commit valid text at this path or remove it from the committed target, then rerun the scan.",
      ) as string,
    });
    expect(indexFailure?.remediation).toMatch(
      /add it to "exclusions" in \.zedbeerc\.jsonc for: .*\blint\b/u,
    );
    expect(`${baseFailure?.message} ${baseFailure?.remediation}`).not.toMatch(
      /staged|Git index|stage it/iu,
    );
  });

  it("is incomplete for LFS and passes an intent-only index without dispatching", async () => {
    let dispatchCalls = 0;
    const lfsReport = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        readIndexChangeSet: async () => addedChangeSet("asset.dat"),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [{ path: "asset.dat", kind: "git-lfs-pointer" }],
          cleanup: async () => undefined,
        }),
        dispatch: async () => {
          dispatchCalls += 1;
          return [];
        },
      }),
    });
    const intentOnlyReport = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        readIndexChangeSet: async () => emptyChangeSet,
        buildIndexSnapshots: async () => {
          throw new Error("snapshots must not be built");
        },
        dispatch: async () => {
          dispatchCalls += 1;
          return [];
        },
      }),
    });

    expect(lfsReport).toMatchObject({ outcome: "incomplete", exitCode: 2 });
    expect(intentOnlyReport).toMatchObject({
      outcome: "pass",
      exitCode: 0,
      changedFileCount: 0,
    });
    expect(dispatchCalls).toBe(1);
  });

  it.each(["assets/logo.png", "app/[id]/(icons)/a+b {1}!.png"])(
    "runs the other checks when only the secrets check needs %s",
    async (path) => {
      let secretsPolicy: string | undefined;
      let otherPolicy: string | undefined;
      const report = await runScan({
        repositoryRoot: "/repo",
        dependencies: dependencies([], {
          readIndexChangeSet: () =>
            Promise.resolve(addedChangeSet(path, "src/a.ts")),
          buildIndexSnapshots: () =>
            Promise.resolve({
              ...snapshotsWithUnsupported(path, "binary"),
              unsupportedEntries: [{ path, kind: "git-lfs-pointer" }],
            }),
          dispatch: (_adapters, context) => {
            secretsPolicy = context.policyForFile?.(
              "secrets",
              path,
              "target",
            ).severity;
            otherPolicy = context.policyForFile?.(
              "secrets",
              "src/a.ts",
              "target",
            ).severity;
            return Promise.resolve([
              {
                result: passing,
                policy: Object.freeze({ ...config.checks.formatting }),
              },
            ]);
          },
        }),
      });

      expect(secretsPolicy).toBe("off");
      expect(otherPolicy).toBe("error");
      expect(report).toMatchObject({
        outcome: "incomplete",
        exitCode: 2,
        appliedPathExclusions: [],
        summary: { incomplete: 1, passed: 1 },
      });
      expect(report.checks[0]?.error).toMatchObject({
        code: "GIT_LFS_POINTER",
        path,
      });
    },
  );

  it("reports every unsupported staged path relevant to enabled checks", async () => {
    let dispatchCalls = 0;
    const unsupportedPaths = [
      "vendor/demo",
      "src/generated.js",
      "assets/photo.png",
      "assets/first.dat",
      "assets/second.dat",
    ];
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        readIndexChangeSet: async () => ({
          files: new Map(
            unsupportedPaths.map((path) => [
              path,
              {
                path,
                status: "added" as const,
                addedRanges: [{ start: 1, end: 1 }],
              },
            ]),
          ),
          isEmpty: false,
          containsAddedLine: () => true,
        }),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [
            { path: "vendor/demo", kind: "submodule" },
            { path: "src/generated.js", kind: "binary" },
            { path: "assets/photo.png", kind: "binary" },
            { path: "assets/first.dat", kind: "git-lfs-pointer" },
            { path: "assets/second.dat", kind: "git-lfs-pointer" },
          ],
          cleanup: async () => undefined,
        }),
        dispatch: async () => {
          dispatchCalls += 1;
          return [];
        },
      }),
    });

    expect(report).toMatchObject({
      outcome: "incomplete",
      exitCode: 2,
      summary: { incomplete: 4 },
    });
    expect(report.checks.map(({ error }) => error)).toMatchObject([
      { code: "GIT_LFS_POINTER", path: "assets/first.dat" },
      { code: "GIT_LFS_POINTER", path: "assets/second.dat" },
      { code: "UNSUPPORTED_BINARY_INPUT", path: "src/generated.js" },
      { code: "GIT_SUBMODULE_UNAVAILABLE", path: "vendor/demo" },
    ]);
    expect(JSON.stringify(report)).not.toContain("assets/photo.png");
    expect(dispatchCalls).toBe(0);
  });

  it("does not report an unchanged unsupported index entry", async () => {
    let dispatchCalls = 0;
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [{ path: "legacy/binary.js", kind: "binary" }],
          cleanup: async () => undefined,
        }),
        dispatch: async () => {
          dispatchCalls += 1;
          return [
            {
              result: passing,
              policy: Object.freeze({ ...config.checks.formatting }),
            },
          ];
        },
      }),
    });

    expect(report).toMatchObject({ outcome: "pass", exitCode: 0 });
    expect(dispatchCalls).toBe(1);
  });

  it("allows an explicitly excluded unsupported path to proceed", async () => {
    const configured = resolveConfig({
      schemaVersion: 2,
      profile: "fast",
      checks: {
        formatting: "error",
        lint: "off",
        types: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
        structuralSecurity: "off",
        secrets: "off",
        duplication: "off",
        dependencyArchitecture: "off",
        deadCode: "off",
        reactCorrectness: "off",
        reactAccessibility: "off",
        vulnerabilities: "off",
      },
      exclusions: [
        {
          files: ["generated/**"],
          checks: ["formatting"],
          reason: "Generated files are intentionally not formatted.",
        },
      ],
    });
    let dispatchCalls = 0;
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configured,
        readIndexChangeSet: async () => addedChangeSet("generated/file.js"),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [
            { path: "generated/file.js", kind: "git-lfs-pointer" },
          ],
          cleanup: async () => undefined,
        }),
        dispatch: async () => {
          dispatchCalls += 1;
          return [
            {
              result: passing,
              policy: configured.checks.formatting,
            },
          ];
        },
      }),
    });

    expect(report).toMatchObject({ outcome: "pass", exitCode: 0 });
    expect(report.appliedPathExclusions).toEqual(configured.exclusions);
    expect(dispatchCalls).toBe(1);
  });

  it("records configured and applied path exclusions in scan reports", async () => {
    const configured = resolveConfig({
      schemaVersion: 2,
      profile: "fast",
      checks: {
        formatting: "error",
        lint: "off",
        types: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
        structuralSecurity: "off",
        secrets: "off",
        duplication: "off",
        dependencyArchitecture: "off",
        deadCode: "off",
        reactCorrectness: "off",
        reactAccessibility: "off",
        vulnerabilities: "off",
      },
      exclusions: [
        {
          files: ["src/legacy/**", "docs/**"],
          checks: ["formatting"],
          reason: "Legacy files are intentionally excluded.",
        },
      ],
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configured,
        readIndexChangeSet: async () =>
          addedChangeSet("src/legacy/file.ts", "src/current/file.ts"),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [],
          cleanup: async () => undefined,
        }),
        dispatch: async () => [
          {
            result: {
              ...passing,
              checkId: "formatting",
              status: "completed",
              durationMs: 1,
              findings: [],
            },
            policy: configured.checks.formatting,
          },
        ],
      }),
    });

    expect(report.configuredPathExclusions).toEqual([
      {
        files: ["src/legacy/**", "docs/**"],
        checks: ["formatting"],
        reason: "Legacy files are intentionally excluded.",
      },
    ]);
    expect(report.appliedPathExclusions).toEqual([
      {
        files: ["src/legacy/**", "docs/**"],
        checks: ["formatting"],
        reason: "Legacy files are intentionally excluded.",
      },
    ]);
    expect(report.summary.findings).toHaveLength(0);
  });

  it("treats a file-scoped enabled check as relevant to binary input", async () => {
    const overrideConfig = resolveConfig({
      schemaVersion: 2,
      profile: "fast",
      checks: {
        formatting: "off",
        lint: "off",
        cyclomaticComplexity: "off",
        readabilityComplexity: "off",
        structuralSecurity: "off",
        reactCorrectness: "off",
        reactAccessibility: "off",
      },
      overrides: [{ files: ["binary.js"], checks: { lint: "error" } }],
    });
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => overrideConfig,
        readIndexChangeSet: async () => ({
          files: new Map([
            [
              "binary.js",
              {
                path: "binary.js",
                status: "added",
                addedRanges: [{ start: 1, end: 1 }],
              },
            ],
          ]),
          isEmpty: false,
          containsAddedLine: () => true,
        }),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [{ path: "binary.js", kind: "binary" }],
          cleanup: async () => undefined,
        }),
      }),
    });

    expect(report.checks).toMatchObject([
      {
        status: "incomplete",
        error: { code: "UNSUPPORTED_BINARY_INPUT", path: "binary.js" },
      },
    ]);
  });

  it("does not reject a binary outside an enabled path override", async () => {
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configWithLintEnabledOnlyFor(["src/**"]),
        readIndexChangeSet: async () => addedChangeSet("vendor/generated.ts"),
        buildIndexSnapshots: async () =>
          snapshotsWithUnsupported("vendor/generated.ts", "binary"),
      }),
    });

    expect(report.checks).not.toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({ code: "UNSUPPORTED_BINARY_INPUT" }),
      }),
    );
  });

  it("rejects a binary inside an enabled path override", async () => {
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configWithLintEnabledOnlyFor(["src/**"]),
        readIndexChangeSet: async () => addedChangeSet("src/generated.ts"),
        buildIndexSnapshots: async () =>
          snapshotsWithUnsupported("src/generated.ts", "binary"),
      }),
    });

    expect(report).toMatchObject({ outcome: "incomplete", exitCode: 2 });
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        status: "incomplete",
        error: expect.objectContaining({
          code: "UNSUPPORTED_BINARY_INPUT",
          path: "src/generated.ts",
        }),
      }),
    );
  });

  it("allows irrelevant binary artifacts to proceed", async () => {
    let dispatchCalls = 0;
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configWithLintEnabledOnlyFor(["src/**"]),
        readIndexChangeSet: async () => addedChangeSet("assets/photo.png"),
        buildIndexSnapshots: async () =>
          snapshotsWithUnsupported("assets/photo.png", "binary"),
        dispatch: async () => {
          dispatchCalls += 1;
          return [];
        },
      }),
    });

    expect(report).toMatchObject({ outcome: "pass", exitCode: 0 });
    expect(dispatchCalls).toBe(1);
  });

  it("uses a renamed file's target path for override relevance", async () => {
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configWithLintEnabledOnlyFor(["src/**"]),
        readIndexChangeSet: async () => ({
          files: new Map([
            [
              "src/generated.ts",
              {
                path: "src/generated.ts",
                previousPath: "vendor/generated.ts",
                status: "renamed",
                addedRanges: [],
              },
            ],
          ]),
          isEmpty: false,
          containsAddedLine: () => false,
        }),
        buildIndexSnapshots: async () =>
          snapshotsWithUnsupported("src/generated.ts", "binary"),
      }),
    });

    expect(report.checks).toContainEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          code: "UNSUPPORTED_BINARY_INPUT",
          path: "src/generated.ts",
        }),
      }),
    );
  });

  it("ignores a renamed file's baseline path for override relevance", async () => {
    let dispatchCalls = 0;
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        loadIndexConfig: async () => configWithLintEnabledOnlyFor(["src/**"]),
        readIndexChangeSet: async () => ({
          files: new Map([
            [
              "vendor/generated.ts",
              {
                path: "vendor/generated.ts",
                previousPath: "src/generated.ts",
                status: "renamed",
                addedRanges: [],
              },
            ],
          ]),
          isEmpty: false,
          containsAddedLine: () => false,
        }),
        buildIndexSnapshots: async () =>
          snapshotsWithUnsupported("vendor/generated.ts", "binary"),
        dispatch: async () => {
          dispatchCalls += 1;
          return [];
        },
      }),
    });

    expect(report).toMatchObject({ outcome: "pass", exitCode: 0 });
    expect(dispatchCalls).toBe(1);
  });

  it("allows ordinary binary assets to proceed with secrets enabled", async () => {
    let dispatchCalls = 0;
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        readIndexChangeSet: async () => ({
          files: new Map([
            [
              "assets/photo.png",
              {
                path: "assets/photo.png",
                status: "added",
                addedRanges: [],
              },
            ],
          ]),
          isEmpty: false,
          containsAddedLine: () => false,
        }),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [{ path: "assets/photo.png", kind: "binary" }],
          cleanup: async () => undefined,
        }),
        dispatch: async () => {
          dispatchCalls += 1;
          return [
            {
              result: passing,
              policy: Object.freeze({ ...config.checks.formatting }),
            },
          ];
        },
      }),
    });

    expect(report).toMatchObject({ outcome: "pass", exitCode: 0 });
    expect(dispatchCalls).toBe(1);
  });

  it("reports the repository-relative path for a staged Git LFS pointer", async () => {
    const report = await runScan({
      repositoryRoot: "/repo",
      dependencies: dependencies([], {
        readIndexChangeSet: async () => addedChangeSet("assets/large.dat"),
        buildIndexSnapshots: async () => ({
          baselineDir: "/tmp/baseline",
          targetDir: "/tmp/target",
          baselineRef: "HEAD",
          targetRef: "index",
          unsupportedEntries: [
            { path: "assets/large.dat", kind: "git-lfs-pointer" },
          ],
          cleanup: async () => undefined,
        }),
      }),
    });

    expect(report.checks[0]).toMatchObject({
      checkId: "zedbee",
      status: "incomplete",
      error: {
        code: "GIT_LFS_POINTER",
        message: "Zedbee cannot inspect a staged Git LFS pointer.",
        path: "assets/large.dat",
      },
    });
  });
});
