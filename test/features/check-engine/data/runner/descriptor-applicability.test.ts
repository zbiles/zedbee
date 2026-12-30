import { describe, expect, it } from "vitest";
import { realpath } from "node:fs/promises";
import { CHECK_METADATA } from "../../../../../src/core/checks/contract/metadata.js";
import { createManagedAdapters } from "../../../../../src/features/check-engine/domain/descriptors.js";
import { loadAnalyzerAdapter } from "../../../../../src/features/check-engine/data/runner/registry.js";
import type { CheckId } from "../../../../../src/core/catalog/check-ids.js";
import type { ChangedFile } from "../../../../../src/core/git/change-set.js";
import type { WorkspaceInspection } from "../../../../../src/core/project/types.js";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import { context } from "./descriptor-context-fixture.js";

describe("default managed execution descriptors", () => {
  it("keeps source-only checks scoped while selecting compiler consumers for renamed and deleted deltas", async () => {
    const original = context();
    const workspace = (root: string): WorkspaceInspection => ({
      relativeRoot: root,
      manifestPath: `${root}/package.json`,
      sourceFiles: [`${root}/value.tsx`],
      tsconfigPaths: [],
      environments: [],
      dependencyDeclarations: [],
    });
    const files: ChangedFile[] = [
      {
        path: "packages/new/value.tsx",
        previousPath: "packages/old/value.tsx",
        status: "renamed",
        addedRanges: [],
      },
      {
        path: "packages/deleted/value.tsx",
        status: "deleted",
        addedRanges: [],
      },
    ];
    const input = {
      ...original,
      changeSet: {
        ...original.changeSet,
        files: new Map(files.map((file) => [file.path, file])),
      },
      baselineInspection: {
        ...original.baselineInspection,
        workspaces: [
          workspace("packages/old"),
          {
            ...workspace("packages/deleted"),
            sourceFiles: [
              "packages/deleted/value.tsx",
              "packages/deleted/caller.tsx",
            ],
          },
        ],
      },
      targetInspection: {
        ...original.targetInspection,
        workspaces: [
          workspace("packages/new"),
          {
            ...workspace("packages/deleted"),
            sourceFiles: ["packages/deleted/caller.tsx"],
          },
        ],
      },
    };
    for (const id of [
      "cyclomaticComplexity",
      "readabilityComplexity",
      "structuralSecurity",
    ]) {
      const adapter = createManagedAdapters().find(
        (adapter) => adapter.id === id,
      )!;
      expect(await adapter.inspect(input)).toMatchObject({
        applies: true,
        requiresBaseline: true,
        targets: [
          {
            id: "packages/new",
            kind: "workspace",
            relativeRoot: "packages/new",
          },
        ],
      });
    }
    // Duplication's denominator includes unchanged sources, so removing a
    // source can change the ratio in the workspace that retains its caller.
    expect(
      await createManagedAdapters()
        .find((adapter) => adapter.id === "duplication")!
        .inspect(input),
    ).toMatchObject({
      applies: true,
      requiresBaseline: true,
      targets: [
        {
          id: "packages/new",
          kind: "workspace",
          relativeRoot: "packages/new",
        },
        {
          id: "packages/deleted",
          kind: "workspace",
          relativeRoot: "packages/deleted",
        },
      ],
    });
    const deletedOnly = {
      ...input,
      changeSet: {
        ...input.changeSet,
        files: new Map([[files[1]!.path, files[1]!]]),
      },
    };
    for (const id of ["formatting", "secrets"]) {
      expect(
        await createManagedAdapters()
          .find((adapter) => adapter.id === id)!
          .inspect(deletedOnly),
      ).toMatchObject({ applies: false });
    }
    for (const id of ["types", "lint"]) {
      const adapter = createManagedAdapters().find(
        (candidate) => candidate.id === id,
      )!;
      expect(await adapter.inspect(input)).toMatchObject({
        applies: true,
        requiresBaseline: true,
        targets: [
          {
            id: "packages/new",
            kind: "workspace",
            relativeRoot: "packages/new",
          },
          {
            id: "packages/deleted",
            kind: "workspace",
            relativeRoot: "packages/deleted",
          },
        ],
      });
      expect(await adapter.inspect(deletedOnly)).toMatchObject({
        applies: true,
        requiresBaseline: true,
        targets: [
          ...(id === "types"
            ? [
                {
                  id: "packages/new",
                  kind: "workspace",
                  relativeRoot: "packages/new",
                },
              ]
            : []),
          {
            id: "packages/deleted",
            kind: "workspace",
            relativeRoot: "packages/deleted",
          },
        ],
      });
    }
    for (const id of ["dependencyArchitecture", "deadCode"]) {
      expect(
        await createManagedAdapters()
          .find((adapter) => adapter.id === id)!
          .inspect(deletedOnly),
      ).toMatchObject({
        applies: true,
        // Graph checks must retain surviving consumers of removed endpoints
        // even if their own source files were unchanged.
        targets: [
          {
            id: "packages/deleted",
            kind: "workspace",
            relativeRoot: "packages/deleted",
          },
          {
            id: "packages/new",
            kind: "workspace",
            relativeRoot: "packages/new",
          },
        ],
      });
    }
  });

  it("runs vulnerability analysis for a deleted baseline lockfile but not a manifest-only change", async () => {
    const original = context();
    const adapter = createManagedAdapters().find(
      (adapter) => adapter.id === "vulnerabilities",
    )!;
    for (const [path, applies] of [
      ["package-lock.json", true],
      ["package.json", false],
    ] as const) {
      const input = {
        ...original,
        config: {
          ...original.config,
          checks: {
            ...original.config.checks,
            vulnerabilities: {
              ...original.config.checks.vulnerabilities,
              when: "relevant" as const,
            },
          },
        },
        baselineInspection: {
          ...original.baselineInspection,
          lockfiles: ["package-lock.json"],
        },
        changeSet: {
          ...original.changeSet,
          files: new Map([
            [path, { path, status: "deleted" as const, addedRanges: [] }],
          ]),
        },
      };
      expect(await adapter.inspect(input)).toMatchObject({ applies });
    }
  });

  it("includes Ink for React correctness and only browser renderers for accessibility", async () => {
    const original = context();
    const workspaces: WorkspaceInspection[] = ["ink", "react-dom", "node"].map(
      (environment) => ({
        relativeRoot: environment,
        manifestPath: `${environment}/package.json`,
        sourceFiles: [`${environment}/view.tsx`],
        tsconfigPaths: [],
        environments:
          environment === "node" ? [] : [environment as "ink" | "react-dom"],
        dependencyDeclarations: [],
      }),
    );
    const input = {
      ...original,
      targetInspection: { ...original.targetInspection, workspaces },
      changeSet: {
        ...original.changeSet,
        files: new Map(
          workspaces.map((workspace) => {
            const path = workspace.sourceFiles[0]!;
            return [
              path,
              { path, status: "modified" as const, addedRanges: [] },
            ];
          }),
        ),
      },
    };
    for (const [id, targets] of [
      ["reactCorrectness", ["ink", "react-dom"]],
      ["reactAccessibility", ["react-dom"]],
    ] as const) {
      expect(
        await createManagedAdapters()
          .find((adapter) => adapter.id === id)!
          .inspect(input),
      ).toMatchObject({
        applies: true,
        targets: targets.map((root) => ({
          id: root,
          kind: "workspace",
          relativeRoot: root,
        })),
      });
    }
  });
  it.each(Object.keys(CHECK_METADATA))(
    "preserves %s applicability across source and dependency changes",
    async (id) => {
      const fixture = await createInspectionFixture();
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
      });
      await fixture.writeJson("tsconfig.json", { include: ["src"] });
      await fixture.write("src/a.tsx", "export const value = 1;\n");
      const snapshotRoot = await realpath(fixture.root);
      const direct = await loadAnalyzerAdapter(id as CheckId);
      const proxy = createManagedAdapters().find(
        (adapter) => adapter.id === id,
      )!;
      for (const when of ["always", "relevant"] as const) {
        for (const path of [
          "src/a.tsx",
          "package.json",
          "tsconfig.json",
          "package-lock.json",
          "unrelated.txt",
        ]) {
          const original = context();
          const workspace = {
            relativeRoot: ".",
            manifestPath: "package.json",
            sourceFiles: ["src/a.tsx"],
            tsconfigPaths: ["tsconfig.json"],
            environments: ["react-dom" as const, "typescript" as const],
            dependencyDeclarations: [],
          };
          const inspection = {
            ...original.targetInspection,
            snapshotRoot,
            workspaces: [workspace],
            lockfiles: ["package-lock.json"],
          };
          const input = {
            ...original,
            repositoryRoot: snapshotRoot,
            snapshots: {
              ...original.snapshots,
              baselineDir: snapshotRoot,
              targetDir: snapshotRoot,
            },
            config: {
              ...original.config,
              checks: {
                ...original.config.checks,
                [id]: { ...original.config.checks[id as CheckId], when },
              },
            },
            changeSet: {
              ...original.changeSet,
              files: new Map([
                [path, { path, status: "modified" as const, addedRanges: [] }],
              ]),
            },
            baselineInspection: inspection,
            targetInspection: inspection,
          };
          expect(await proxy.inspect(input)).toEqual(
            await direct.inspect(input),
          );
        }
      }
    },
  );
});
