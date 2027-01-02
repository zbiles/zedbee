import { describe, expect, it, vi } from "vitest";
import { loadSnapshotProgramInput } from "#src/core/checks/compiler/config/config.js";
import { SnapshotConfigurationError } from "#src/core/checks/compiler/config/config-validation.js";
import { createCompilerConfigurationInputResolver } from "#src/core/checks/compiler/config/configuration-paths.js";
import { projectInputsMayHaveChanged } from "#src/core/checks/applicability/project-inputs.js";
import { inspectManagedCheck } from "#src/core/checks/applicability/inspect-check.js";
import { resolveConfig } from "#src/core/configuration/profiles.js";
import type { WorkspaceInspection } from "#src/core/project/types.js";
import { inspectRepository } from "#src/core/project/inspect-repository.js";
import { createInspectionFixture } from "#test/core/project/fixture.js";

const compilerConfigurationPaths = async (
  snapshotRoot: string,
  workspace: WorkspaceInspection,
) =>
  (await createCompilerConfigurationInputResolver(snapshotRoot)(workspace))
    .paths;

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: vi.fn(actual.readdir),
    lstat: vi.fn(actual.lstat),
    open: vi.fn(actual.open),
  };
});

it("retains project analysis when bounded config metadata cannot establish relevance", async () => {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "root" });
  await fixture.writeJson("tsconfig.json", {
    extends: Array.from({ length: 1024 }, (_, i) => `./config-${i}.md`),
    include: ["src"],
  });
  await fixture.write("src/main.ts", "export const value=1;");
  const inspection = await inspectRepository(fixture.root);
  const path = "config-1023.md";
  const context = {
    repositoryRoot: fixture.root,
    baselineInspection: inspection,
    targetInspection: inspection,
    config: resolveConfig({ schemaVersion: 2 }),
    changeSet: {
      files: new Map([
        [path, { path, status: "modified" as const, addedRanges: [] }],
      ]),
      isEmpty: false,
      containsAddedLine: () => false,
    },
  };
  expect(
    await projectInputsMayHaveChanged(context, {
      id: ".",
      relativeRoot: ".",
      kind: "workspace",
    }),
  ).toBe(true);
});

describe("graph analyzer configuration applicability", () => {
  it("follows transitive extends and directory references, retaining missing roots and stopping cycles", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("web/package.json", { name: "web" });
    await fixture.writeJson("web/tsconfig.json", {
      extends: ["../config/base", "./missing"],
      references: [{ path: "../shared" }],
    });
    await fixture.writeJson("config/base.json", { extends: "./deep.json" });
    await fixture.writeJson("config/deep.json", { extends: "./base.json" });
    await fixture.writeJson("shared/tsconfig.json", {
      references: [{ path: "../nested/config.json" }],
    });
    await fixture.writeJson("nested/config.json", {});
    const inspection = await inspectRepository(fixture.root);
    const workspace = inspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === "web",
    )!;
    expect(
      [
        ...(await compilerConfigurationPaths(inspection.snapshotRoot, {
          ...workspace,
          tsconfigPaths: [...workspace.tsconfigPaths, "web/missing-root.json"],
        })),
      ].sort(),
    ).toEqual([
      "config/base",
      "config/base.json",
      "config/deep.json",
      "nested/config.json",
      "shared/tsconfig.json",
      "web/missing",
      "web/missing-root.json",
      "web/missing.json",
      "web/tsconfig.json",
    ]);
  });

  it("accepts contained config aliases while excluding external and ignored targets", async () => {
    const fixture = await createInspectionFixture();
    const outside = await createInspectionFixture();
    await fixture.writeJson("web/package.json", { name: "web" });
    await fixture.writeJson("web/tsconfig.json", {
      extends: [
        "../config/alias.json",
        "../external.json",
        "../ignored.json",
        "../../escape.json",
      ],
    });
    await fixture.writeJson("config/base.json", { extends: "./deep.json" });
    await fixture.writeJson("config/deep.json", {});
    await fixture.writeJson("node_modules/private/config.json", {
      extends: "../../leaked.json",
    });
    await fixture.writeJson("node_modules/leaked.json", {});
    await outside.writeJson("external.json", {
      extends: "./must-not-follow.json",
    });
    const inspection = await inspectRepository(fixture.root);
    await fixture.symlink("base.json", "config/alias.json");
    await fixture.symlink("node_modules/private/config.json", "ignored.json");
    await fixture.symlink(`${outside.root}/external.json`, "external.json");
    const workspace = inspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === "web",
    )!;
    expect(
      [
        ...(await compilerConfigurationPaths(
          inspection.snapshotRoot,
          workspace,
        )),
      ].sort(),
    ).toEqual([
      "config/alias.json",
      "config/base.json",
      "config/deep.json",
      // Watched in case they become usable; what they extend is never read.
      "external.json",
      "ignored.json",
      "web/tsconfig.json",
    ]);
  });

  it("records intermediate file links and directory links without changing lexical extends bases", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("web/package.json", { name: "web" });
    await fixture.writeJson("web/tsconfig.json", {
      extends: "../alias/config.json",
    });
    await fixture.writeJson("canonical/base.json", {
      extends: "./relative.json",
    });
    await fixture.writeJson("deep/actual/relative.json", {});
    await fixture.writeJson("canonical/relative.json", {
      extends: "./must-not-follow.json",
    });
    await fixture.writeJson("canonical/must-not-follow.json", {});
    await fixture.symlink(
      "../elsewhere/middle.json",
      "deep/actual/config.json",
    );
    await fixture.symlink(
      "../../canonical/base.json",
      "deep/elsewhere/middle.json",
    );
    await fixture.symlink("deep/actual", "alias");
    const inspection = await inspectRepository(fixture.root);
    const workspace = inspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === "web",
    )!;
    const paths = await compilerConfigurationPaths(
      inspection.snapshotRoot,
      workspace,
    );
    expect([...paths]).toEqual(
      expect.arrayContaining([
        "web/tsconfig.json",
        "alias",
        "alias/config.json",
        "deep/elsewhere/middle.json",
        "canonical/base.json",
        "alias/relative.json",
        "deep/actual/relative.json",
      ]),
    );
    expect(paths.has("canonical/relative.json")).toBe(false);
    expect(paths.has("canonical/must-not-follow.json")).toBe(false);
    for (const path of [
      "canonical/base.json",
      "deep/elsewhere/middle.json",
      "alias",
    ]) {
      const context = {
        repositoryRoot: fixture.root,
        baselineInspection: inspection,
        targetInspection: inspection,
        config: resolveConfig({ schemaVersion: 2, profile: "thorough" }),
        changeSet: {
          files: new Map([
            [path, { path, status: "modified" as const, addedRanges: [] }],
          ]),
          isEmpty: false,
          containsAddedLine: () => false,
        },
      };
      expect(
        await projectInputsMayHaveChanged(context, {
          id: "web",
          kind: "workspace",
          relativeRoot: "web",
        }),
      ).toBe(true);
    }
  });

  it.each(["deadCode", "dependencyArchitecture"] as const)(
    "%s schedules JavaScript workspaces for canonical-target-only invalid inherited config changes",
    async (checkId) => {
      const baseline = await createInspectionFixture();
      const target = await createInspectionFixture();
      for (const fixture of [baseline, target]) {
        await fixture.writeJson("web/package.json", {
          name: "web",
          type: "module",
        });
        await fixture.write("web/src/index.js", "export const value = 1;");
        await fixture.writeJson("web/tsconfig.json", {
          extends: "../config/alias.json",
          include: ["src"],
          compilerOptions: { allowJs: true },
        });
        await fixture.writeJson("config/base.json", {
          compilerOptions: { paths: { "@/*": ["../web/src/*"] } },
        });
        await fixture.symlink("middle.json", "config/alias.json");
        await fixture.symlink("base.json", "config/middle.json");
      }
      await target.write(
        "config/base.json",
        "{ invalid inherited configuration",
      );
      const baselineInspection = await inspectRepository(baseline.root);
      const targetInspection = await inspectRepository(target.root);
      const workspace = targetInspection.workspaces.find(
        ({ relativeRoot }) => relativeRoot === "web",
      )!;
      const context = {
        repositoryRoot: target.root,
        baselineInspection,
        targetInspection,
        config: resolveConfig({ schemaVersion: 2, profile: "thorough" }),
        changeSet: {
          files: new Map([
            [
              "config/base.json",
              {
                path: "config/base.json",
                status: "modified" as const,
                addedRanges: [],
              },
            ],
          ]),
          isEmpty: false,
          containsAddedLine: () => false,
        },
      };
      expect(await inspectManagedCheck(checkId, context)).toMatchObject({
        applies: true,
        targets: [{ id: "web", kind: "workspace", relativeRoot: "web" }],
      });
      expect(
        await projectInputsMayHaveChanged(
          context,
          { id: "web", kind: "workspace", relativeRoot: "web" },
          "deletions",
        ),
      ).toBe(true);
      await expect(
        loadSnapshotProgramInput(
          targetInspection.snapshotRoot,
          targetInspection.snapshotRoot,
          workspace,
        ),
      ).rejects.toBeInstanceOf(SnapshotConfigurationError);
    },
  );
});
