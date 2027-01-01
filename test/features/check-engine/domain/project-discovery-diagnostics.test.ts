import { describe, expect, it } from "vitest";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { GitClient } from "../../../../src/core/git/client.js";
import { readStagedChangeSet } from "../../../../src/core/git/read-change-set.js";
import { buildSnapshotPair } from "../../../../src/core/git/snapshot/build.js";
import { onTestFinished } from "vitest";
import { join } from "node:path";
import { DEFAULT_CHECK_ADAPTERS } from "../../../../src/features/check-engine/domain/descriptors.js";
import { inspectManagedCheck } from "../../../../src/core/checks/applicability/inspect-check.js";
import { dispatchChecks } from "../../../../src/features/check-engine/domain/dispatch/dispatcher.js";
import type { CheckRunContext } from "../../../../src/core/checks/contract/adapter.js";
import { createFilePolicyResolver } from "../../../../src/core/configuration/file-policy.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import type { ResolvedConfig } from "../../../../src/core/configuration/resolved-config.js";
import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { evaluatePolicy } from "../../../../src/features/analysis/domain/policy.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";

const sourceChecks: readonly CheckId[] = [
  "lint",
  "types",
  "cyclomaticComplexity",
  "readabilityComplexity",
  "structuralSecurity",
  "duplication",
  "dependencyArchitecture",
  "deadCode",
  "reactCorrectness",
  "reactAccessibility",
];

async function contextFor(
  paths: readonly string[],
  config = resolveConfig({ schemaVersion: 2, profile: "thorough" }),
  unrelatedWorkspace = false,
): Promise<CheckRunContext> {
  const baseline = await createInspectionFixture();
  const target = await createInspectionFixture();
  for (const path of paths)
    await target.write(path, "export const value = 1;\n");
  if (unrelatedWorkspace)
    await target.writeJson("pkg/package.json", { name: "pkg" });
  const files = new Map(
    paths.map((path) => [
      path,
      { path, status: "added" as const, addedRanges: [{ start: 1, end: 1 }] },
    ]),
  );
  const changeSet: ChangeSet = {
    files,
    isEmpty: files.size === 0,
    containsAddedLine: (path, line) => files.has(path) && line === 1,
  };
  return {
    repositoryRoot: target.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: baseline.root,
      targetDir: target.root,
      baselineRef: "a".repeat(40),
      targetRef: "b".repeat(40),
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(baseline.root),
    targetInspection: await inspectRepository(target.root),
    target: { id: ".", kind: "repository", relativeRoot: "." },
    policy: config.checks.lint,
    policyForFile: createFilePolicyResolver(config, changeSet),
    signal: new AbortController().signal,
  };
}

function adaptersFor(ids: readonly CheckId[]) {
  return DEFAULT_CHECK_ADAPTERS.filter((adapter) =>
    ids.includes(adapter.id as CheckId),
  );
}

describe("project discovery diagnostics through dispatch", () => {
  it.each(sourceChecks)(
    "reports incomplete %s when changed source has no discovered project",
    async (checkId) => {
      const context = await contextFor(["src/value.tsx"]);
      expect(context.targetInspection.workspaces).toEqual([]);

      const results = await dispatchChecks(adaptersFor([checkId]), context);

      expect(results).toHaveLength(1);
      expect(results[0]?.result).toMatchObject({
        checkId,
        status: "incomplete",
        findings: [],
        error: {
          code: "PROJECT_NOT_DISCOVERED",
          path: "src/value.tsx",
          message: expect.stringContaining("project"),
          remediation: expect.any(String),
        },
      });
      expect(evaluatePolicy(results, context.config).outcome).toBe(
        "incomplete",
      );
    },
  );

  it("skips unowned changed source alongside an unrelated project", async () => {
    const context = await contextFor(["tools/orphan.js"], undefined, true);
    const results = await dispatchChecks(adaptersFor(["lint"]), context);
    expect(results[0]?.result).toMatchObject({
      status: "skipped",
      skipReason: expect.stringContaining("tools/orphan.js"),
    });
  });

  it("continues a covered check alongside an uncovered input", async () => {
    const context = await contextFor(
      ["tools/orphan.js", "pkg/covered.js"],
      undefined,
      true,
    );
    const results = await dispatchChecks(adaptersFor(["lint"]), context);
    expect(results.map(({ result }) => result)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "skipped",
          skipReason: expect.stringContaining("tools/orphan.js"),
        }),
        expect.objectContaining({ target: "pkg", status: "completed" }),
      ]),
    );
  });

  it("rejects malformed nested manifests instead of skipping their sources", async () => {
    const context = await contextFor(["tools/orphan.js"], undefined, true);
    await mkdir(join(context.snapshots.targetDir, "tools"), {
      recursive: true,
    });
    await writeFile(
      join(context.snapshots.targetDir, "tools/package.json"),
      "{",
    );
    await expect(
      inspectRepository(context.snapshots.targetDir),
    ).rejects.toMatchObject({ code: "INVALID_SNAPSHOT_DATA" });
  });

  it("sets unsafe names aside for refusal instead of displaying them", async () => {
    const path = "tools/unsafe\u202ename.js";
    const context = await contextFor([path], undefined, true);
    expect(context.targetInspection.unsupportedSourceNames).toEqual([path]);
    const results = await dispatchChecks(adaptersFor(["lint"]), context);
    expect(JSON.stringify(results)).not.toContain("\u202e");
  });

  it("summarizes multiple unowned paths in one skipped check", async () => {
    const context = await contextFor(
      ["tools/one.js", "tools/two.js", "pkg/covered.js"],
      undefined,
      true,
    );
    const results = await dispatchChecks(adaptersFor(["lint"]), context);
    const skipped = results.filter(({ result }) => result.status === "skipped");
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.result.skipReason).toContain("tools/one.js");
    expect(skipped[0]?.result.skipReason).toContain("tools/two.js");
  });

  it("names changed source left out because its folder looks like output", async () => {
    const context = await contextFor(
      [
        "pkg/covered.js",
        "pkg/src/build/tool.js",
        "pkg/generated/api.js",
        "pkg/src/build/notes.md",
        "pkg/node_modules/left-pad/index.js",
      ],
      undefined,
      true,
    );
    const results = await dispatchChecks(
      adaptersFor(["lint", "structuralSecurity"]),
      context,
    );
    expect(
      results
        .filter(({ result }) => result.status === "skipped")
        .map(({ result }) => [result.checkId, result.skipReason]),
    ).toEqual(
      ["lint", "structuralSecurity"].map((checkId) => [
        checkId,
        'Not checked, in a build or generated folder: "pkg/generated/api.js", "pkg/src/build/tool.js"',
      ]),
    );
    expect(
      results.filter(({ result }) => result.status === "completed"),
    ).toHaveLength(2);
  });

  it("does not name left-out source for a check turned off there", async () => {
    const context = await contextFor(
      ["pkg/covered.js", "pkg/generated/api.js"],
      resolveConfig({
        schemaVersion: 2,
        profile: "thorough",
        exclusions: [
          {
            files: ["**/generated/**"],
            checks: ["lint"],
            reason: "generated",
          },
        ],
      }),
      true,
    );
    const results = await dispatchChecks(adaptersFor(["lint"]), context);
    expect(results.map(({ result }) => result.status)).toEqual(["completed"]);
  });

  it("retains incomplete coverage for a lost baseline owner alongside an independent script", async () => {
    const context = await contextFor(
      ["tools/orphan.js", "old/covered.js"],
      undefined,
      true,
    );
    await mkdir(join(context.snapshots.baselineDir, "old"), {
      recursive: true,
    });
    await writeFile(
      join(context.snapshots.baselineDir, "old/package.json"),
      JSON.stringify({ name: "former-owner" }),
    );
    const baselineInspection = await inspectRepository(
      context.snapshots.baselineDir,
    );
    const results = await dispatchChecks(adaptersFor(["lint"]), {
      ...context,
      baselineInspection,
    });
    expect(
      results.some(
        ({ result }) =>
          result.status === "incomplete" &&
          result.error?.paths?.includes("old/covered.js"),
      ),
    ).toBe(true);
    expect(
      results.some(
        ({ result }) =>
          result.status === "skipped" &&
          result.skipReason?.includes("tools/orphan.js"),
      ),
    ).toBe(true);
  });

  it("keeps required typed lint incomplete while skipping an independent JavaScript file", async () => {
    const context = await contextFor(
      ["tools/orphan.js", "tools/uncovered.ts", "pkg/covered.js"],
      undefined,
      true,
    );
    const results = await dispatchChecks(adaptersFor(["lint"]), context);
    expect(
      results.some(
        ({ result }) =>
          result.status === "incomplete" &&
          result.error?.paths?.includes("tools/uncovered.ts"),
      ),
    ).toBe(true);
    expect(
      results.some(
        ({ result }) =>
          result.status === "skipped" &&
          result.skipReason?.includes("tools/orphan.js"),
      ),
    ).toBe(true);
  });

  it.each([
    "structuralSecurity",
    "cyclomaticComplexity",
    "readabilityComplexity",
  ] as const)(
    "does not parse explicitly excluded changed sources during %s",
    async (checkId) => {
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "thorough",
        overrides: [
          { files: ["pkg/excluded.js"], checks: { [checkId]: "off" } },
        ],
      });
      const context = await contextFor(
        ["pkg/covered.js", "pkg/excluded.js"],
        config,
        true,
      );
      await writeFile(
        join(context.snapshots.targetDir, "pkg/excluded.js"),
        "export const broken = {",
      );
      const results = await dispatchChecks(adaptersFor([checkId]), context);
      expect(results.map(({ result }) => result.status)).toEqual(["completed"]);
    },
  );

  it.runIf(process.platform !== "win32").each([false, true])(
    "attributes a staged React accessibility finding to its linked workspace with a physical-path exclusion: %s",
    async (excluded) => {
      const repository = await createGitRepository("zedbee-linked-project-");
      await repository.write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["packages/linked"] }),
      );
      await repository.write(
        "internal/app/package.json",
        JSON.stringify({
          name: "app",
          dependencies: { react: "19.0.0", "react-dom": "19.0.0" },
        }),
      );
      await repository.write(
        "internal/app/index.jsx",
        "export const Component = () => <img alt='ok' />;\n",
      );
      await mkdir(join(repository.root, "packages"), { recursive: true });
      await symlink(
        "../internal/app",
        join(repository.root, "packages/linked"),
      );
      await repository.commitAll("baseline");
      await repository.write(
        "internal/app/index.jsx",
        "export const Component = () => <img />;\n",
      );
      await repository.git(["add", "--", "internal/app/index.jsx"]);
      const git = new GitClient(repository.root);
      const changeSet = await readStagedChangeSet(git);
      const snapshots = await buildSnapshotPair(repository.root, git);
      onTestFinished(snapshots.cleanup);
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "thorough",
        ...(excluded
          ? {
              exclusions: [
                {
                  files: ["internal/app/index.jsx"],
                  checks: ["reactAccessibility"],
                  reason: "Fixture exclusion",
                },
              ],
            }
          : {}),
      });
      const results = await dispatchChecks(
        adaptersFor(["reactAccessibility"]),
        {
          repositoryRoot: repository.root,
          changeSet,
          snapshots,
          config,
          baselineInspection: await inspectRepository(snapshots.baselineDir),
          targetInspection: await inspectRepository(snapshots.targetDir),
          signal: new AbortController().signal,
          policyForFile: createFilePolicyResolver(config, changeSet),
        },
      );
      expect(results).toHaveLength(1);
      if (excluded) {
        expect(results[0]?.result).toMatchObject({
          status: "skipped",
          findings: [],
        });
        return;
      }
      expect(results[0]?.result).toMatchObject({
        status: "completed",
        target: "packages/linked",
        findings: expect.arrayContaining([
          expect.objectContaining({
            location: expect.objectContaining({
              file: "packages/linked/index.jsx",
            }),
          }),
        ]),
      });
    },
  );

  it.runIf(process.platform !== "win32")(
    "reports a staged TypeScript diagnostic for a linked workspace",
    async () => {
      const repository = await createGitRepository("zedbee-linked-types-");
      await repository.write(
        "package.json",
        JSON.stringify({ name: "root", workspaces: ["packages/linked"] }),
      );
      await repository.write(
        "internal/app/package.json",
        JSON.stringify({ name: "app" }),
      );
      await repository.write(
        "internal/app/tsconfig.json",
        JSON.stringify({ compilerOptions: { strict: true }, include: ["src"] }),
      );
      await repository.write(
        "internal/app/src/index.ts",
        "export const value: string = 'ok';\n",
      );
      await mkdir(join(repository.root, "packages"), { recursive: true });
      await symlink(
        "../internal/app",
        join(repository.root, "packages/linked"),
      );
      await repository.commitAll("baseline");
      await repository.write(
        "internal/app/src/index.ts",
        "export const value: string = 1;\n",
      );
      await repository.git(["add", "--", "internal/app/src/index.ts"]);
      const git = new GitClient(repository.root);
      const changeSet = await readStagedChangeSet(git);
      const snapshots = await buildSnapshotPair(repository.root, git);
      onTestFinished(snapshots.cleanup);
      const config = resolveConfig({ schemaVersion: 2, profile: "thorough" });
      const results = await dispatchChecks(adaptersFor(["types"]), {
        repositoryRoot: repository.root,
        changeSet,
        snapshots,
        config,
        baselineInspection: await inspectRepository(snapshots.baselineDir),
        targetInspection: await inspectRepository(snapshots.targetDir),
        signal: new AbortController().signal,
        policyForFile: createFilePolicyResolver(config, changeSet),
      });
      expect(
        results[0]?.result,
        JSON.stringify(results[0]?.result),
      ).toMatchObject({
        status: "completed",
        target: "packages/linked",
        findings: expect.arrayContaining([
          expect.objectContaining({
            rule: "typescript/TS2322",
            location: expect.objectContaining({
              file: "packages/linked/src/index.ts",
            }),
          }),
        ]),
      });
    },
  );

  it.each(["override", "pathExclusion"])(
    "respects a per-file %s before reporting missing projects",
    async (policyKind) => {
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "thorough",
        ...(policyKind === "override"
          ? { overrides: [{ files: ["src/**"], checks: { lint: "off" } }] }
          : {
              exclusions: [
                {
                  files: ["src/**"],
                  checks: ["lint"],
                  reason: "Fixture exclusion",
                },
              ],
            }),
      });
      const context = await contextFor(["src/value.ts"], config);

      const results = await dispatchChecks(adaptersFor(["lint"]), context);

      expect(results[0]?.result).toMatchObject({ status: "skipped" });
      expect(evaluatePolicy(results, config).outcome).toBe("pass");
    },
  );

  it("reports the enabled changed file when another file is excluded", async () => {
    const config: ResolvedConfig = resolveConfig({
      schemaVersion: 2,
      profile: "thorough",
      overrides: [{ files: ["src/ignored.ts"], checks: { lint: "off" } }],
    });
    const context = await contextFor(
      ["src/ignored.ts", "src/included.ts"],
      config,
    );

    const results = await dispatchChecks(adaptersFor(["lint"]), context);

    expect(results[0]?.result.error).toMatchObject({
      code: "PROJECT_NOT_DISCOVERED",
      path: "src/included.ts",
    });
  });

  it.each([
    { path: "src/disabled.ts", status: "skipped" },
    { path: "src/enabled.ts", status: "incomplete" },
  ])(
    "uses actual file policy for an off root and enabled override: $path",
    async ({ path, status }) => {
      const config = resolveConfig({
        schemaVersion: 2,
        profile: "thorough",
        checks: { lint: "off" },
        overrides: [{ files: ["src/enabled.ts"], checks: { lint: "error" } }],
      });
      const context = await contextFor([path], config);

      const results = await dispatchChecks(adaptersFor(["lint"]), context);

      expect(results[0]?.result.status).toBe(status);
    },
  );

  it("ignores source in standard excluded directories", async () => {
    const context = await contextFor([
      "node_modules/dependency/index.ts",
      "app/generated/types.ts",
      "dist/output.js",
    ]);

    const results = await dispatchChecks(adaptersFor(sourceChecks), context);

    expect(results).toHaveLength(sourceChecks.length);
    expect(results.every(({ result }) => result.status === "skipped")).toBe(
      true,
    );
  });

  it("limits Python explanations to present Python endpoints", async () => {
    for (const files of [
      [
        {
          path: "new.py",
          previousPath: "old.js",
          status: "renamed" as const,
          addedRanges: [],
        },
      ],
      [
        {
          path: "new.js",
          previousPath: "old.py",
          status: "renamed" as const,
          addedRanges: [],
        },
      ],
      [{ path: "gone.py", status: "deleted" as const, addedRanges: [] }],
      [],
      [
        { path: "script.py", status: "added" as const, addedRanges: [] },
        { path: "notes.md", status: "added" as const, addedRanges: [] },
      ],
      [
        { path: "script.py", status: "added" as const, addedRanges: [] },
        { path: "file.js", status: "added" as const, addedRanges: [] },
      ],
    ]) {
      const context = await contextFor([]);
      const changes = {
        ...context.changeSet,
        files: new Map(files.map((file) => [file.path, file])),
        isEmpty: files.length === 0,
      };
      const result = await inspectManagedCheck("lint", {
        ...context,
        changeSet: changes,
      });
      expect(result).toMatchObject({
        applies: false,
        reason: "No supported changed source files",
      });
    }
  });

  it("lets project Prettier consider Python through its plugins", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { engine: "project" } },
    });
    const context = await contextFor(["script.py"], config);
    expect(await inspectManagedCheck("formatting", context)).toMatchObject({
      applies: true,
    });
  });

  it("keeps TypeScript and renderer checks irrelevant without matching changed source", async () => {
    const javascript = await contextFor(["src/value.js"]);
    const types = await dispatchChecks(adaptersFor(["types"]), javascript);
    expect(types[0]?.result).toMatchObject({
      status: "skipped",
      skipReason: "No supported changed TypeScript source files",
    });

    const docs = await contextFor(["README.md"]);
    const renderers = await dispatchChecks(
      adaptersFor(["reactCorrectness", "reactAccessibility"]),
      docs,
    );
    expect(renderers.map(({ result }) => result.skipReason).sort()).toEqual([
      "No React renderer detected",
      "No browser DOM renderer detected",
    ]);
  });
});
