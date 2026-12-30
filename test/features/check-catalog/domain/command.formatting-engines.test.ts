import { describe, expect, it } from "vitest";
import { executeChecksCommand } from "../../../../src/features/check-catalog/cli/command.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { terminal, configuredDependencies } from "./command-fixture.js";

describe("executeChecksCommand", () => {
  it("describes a nested project engine under a managed root", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { engine: "managed" } },
      overrides: [
        {
          files: ["packages/app/**"],
          checks: { formatting: { engine: "project" } },
        },
      ],
    });

    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      io,
      {
        ...configuredDependencies(config),
        discoverProjectPrettier: async () => [
          {
            projectRoot: "packages/app",
            status: "available",
            version: "3.9.6",
            executableConfig: false,
            configPaths: ["packages/app/.prettierrc.json"],
          },
        ],
      },
    );

    expect(result.checks.find(({ id }) => id === "formatting")).toMatchObject({
      engine: {
        name: "Mixed Prettier engines",
        version: "2 configurations",
        license: "mixed",
      },
      effectiveEngines: [
        {
          kind: "managed",
          projectRoot: ".",
          name: "Prettier",
          version: "3.9.6",
          license: "MIT",
        },
        {
          kind: "project",
          projectRoot: "packages/app",
          name: "Project Prettier",
          version: "3.9.6",
          license: "project-installed",
        },
      ],
      limitation:
        "Uses the project's installed Prettier, native configuration, and plugins under explicit trust.",
    });
  });

  it("reports every effective formatting engine in a mixed-project repository", async () => {
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: { formatting: { engine: "managed" } },
      overrides: [
        {
          files: ["packages/app/**"],
          checks: { formatting: { engine: "project" } },
        },
        {
          files: ["packages/docs/**"],
          checks: { formatting: { engine: "project" } },
        },
      ],
    });

    const io = terminal();
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "text", color: false },
      io,
      {
        ...configuredDependencies(config),
        discoverProjectPrettier: async () => [
          {
            projectRoot: "packages/app",
            status: "available",
            version: "3.9.6",
            executableConfig: false,
            configPaths: ["packages/app/.prettierrc.json"],
          },
          {
            projectRoot: "packages/docs",
            status: "available",
            version: "3.0.3",
            executableConfig: false,
            configPaths: ["packages/docs/.prettierrc.json"],
          },
        ],
      },
    );

    const formatting = result.checks.find(({ id }) => id === "formatting") as
      | ((typeof result.checks)[number] & {
          readonly effectiveEngines: readonly unknown[];
        })
      | undefined;
    expect(formatting?.engine).toEqual({
      name: "Mixed Prettier engines",
      version: "3 configurations",
      license: "mixed",
    });
    expect(formatting?.effectiveEngines).toEqual([
      {
        kind: "managed",
        projectRoot: ".",
        name: "Prettier",
        version: "3.9.6",
        license: "MIT",
      },
      {
        kind: "project",
        projectRoot: "packages/app",
        name: "Project Prettier",
        version: "3.9.6",
        license: "project-installed",
      },
      {
        kind: "project",
        projectRoot: "packages/docs",
        name: "Project Prettier",
        version: "3.0.3",
        license: "project-installed",
      },
    ]);
    expect(io.stdout.join("")).toContain(
      "Engine scope packages/app: Project Prettier 3.9.6",
    );
    expect(io.stdout.join("")).toContain(
      "Engine scope packages/docs: Project Prettier 3.0.3",
    );
  });
});

it.each(["empty", "failed"] as const)(
  "distinguishes %s project Prettier discovery",
  async (kind) => {
    const deps = configuredDependencies(
      resolveConfig({
        schemaVersion: 2,
        checks: { formatting: { engine: "project" } },
      }),
    );
    const result = await executeChecksCommand(
      { cwd: "/repo", format: "json", color: false },
      terminal(),
      {
        ...deps,
        discoverProjectPrettier: async () => {
          if (kind === "failed") throw new Error("fixture failure");
          return [];
        },
      },
    );
    const engine = result.checks.find(
      (check) => check.id === "formatting",
    )!.engine;
    expect(engine.version).toMatch(
      kind === "failed" ? /^unavailable$/u : /^missing$/u,
    );
  },
);

it("reports selected formatting owners rather than untracked or managed-only sibling manifests", async () => {
  const repo = await createGitRepository();
  await repo.write(
    "package.json",
    '{"name":"fixture","workspaces":["packages/*"]}',
  );
  await repo.write(
    "packages/app/package.json",
    '{"name":"app","devDependencies":{"prettier":"^3.0.0"}}',
  );
  await repo.write(
    "packages/managed/package.json",
    '{"name":"managed","devDependencies":{"prettier":"^3.0.0"}}',
  );
  await repo.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      overrides: [
        {
          files: ["packages/app/**"],
          checks: { formatting: { engine: "project" } },
        },
      ],
    }),
  );
  await repo.git(["add", "--all"]);
  await repo.write("packages/app/package.json", '{"name":"app"}');
  // Installation metadata can be read locally, but the declaration's range
  // must still come from the staged manifest that selected this owner.
  await repo.write(
    "packages/app/node_modules/prettier/package.json",
    '{"version":"3.9.6"}',
  );
  await repo.write(
    "packages/app/node_modules/prettier/index.mjs",
    "export {};",
  );
  await repo.write(
    "packages/untracked/package.json",
    '{"name":"untracked","devDependencies":{"prettier":"^3.0.0"}}',
  );
  const result = await executeChecksCommand(
    { cwd: repo.root, format: "json", color: false },
    terminal(),
  );
  expect(result.exitCode).toBe(0);
  expect(
    result.checks.find(({ id }) => id === "formatting")?.effectiveEngines,
  ).toEqual([
    expect.objectContaining({ kind: "managed", projectRoot: "." }),
    expect.objectContaining({
      kind: "project",
      projectRoot: "packages/app",
      version: "3.9.6",
    }),
  ]);
});
