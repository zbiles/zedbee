import { initFileChange } from "#src/shared/file-change.js";
import { describe, expect, it } from "vitest";
import { format } from "prettier";
import { parse } from "jsonc-parser";
import { createInitProposal } from "#src/features/init/domain/proposal.js";
import { formatInitProposal } from "#src/features/init/domain/format-proposal.js";
import { DEFAULT_FORMATTING_SETTINGS } from "#src/core/configuration/checks/formatting.js";
import { configFileSchema } from "#src/core/configuration/schema.js";
import { resolveConfig } from "#src/core/configuration/profiles.js";
import { createFilePolicyResolver } from "#src/core/configuration/file-policy.js";
import type { RepositoryInspection } from "#src/core/project/types.js";

const inspection: RepositoryInspection = {
  snapshotRoot: "/repo",
  packageManager: "npm",
  lockfiles: [],
  workspaces: [],
};

const options = {
  repositoryRoot: "/repo",
  profile: "recommended" as const,
  hook: "none" as const,
  formatting: "project" as const,
  formattingProjectRoots: ["web"],
  formattingRootProject: false,
};

function policy(after: string) {
  return createFilePolicyResolver(
    resolveConfig(configFileSchema.parse(parse(after))),
    { files: new Map(), isEmpty: true, containsAddedLine: () => false },
  );
}

/** The parts of a written settings file that these tests read. */
const settingsIn = (source: string) =>
  parse(source) as {
    readonly checks: { readonly formatting: unknown };
    readonly exclusions?: readonly unknown[];
  };

describe("setup formatting", () => {
  const TABBED = '{\n\t"files": ["dist", "src"],\n\t"private": true\n}\n';

  it.each([
    [
      "follows the managed formatter where that check covers it",
      { formatting: "managed" as const },
      '{\n  "files": [\n    "dist",\n    "src"\n  ],\n  "private": true\n}\n',
    ],
    [
      "keeps its own style when formatting is off",
      { formatting: "off" as const },
      TABBED,
    ],
    [
      "keeps its own style when the project formats it",
      { formatting: "project" as const, formattingRootProject: true },
      TABBED,
    ],
  ])("package.json %s", async (_case, choice, expected) => {
    const proposal = await formatInitProposal(
      createInitProposal(inspection, {
        ...options,
        ...choice,
        configBefore: null,
        hookChanges: [
          initFileChange("package.json", '{"private":true}\n', TABBED, 0o644),
        ],
      }),
    );
    const manifest = proposal.files.find(
      ({ relativePath }) => relativePath === "package.json",
    );
    expect(manifest?.after).toBe(expected);
  });

  it("keeps root project source native and setup data managed across repeat review", async () => {
    const rootOptions = {
      ...options,
      formattingProjectRoots: [],
      formattingRootProject: true,
      formattingScope: "repository" as const,
      formattingScopeRoots: ["."],
    };
    const before = `{
      "schemaVersion": 2,
      "overrides": [{
        // Keep this existing override explanation.
        "files": ["docs/**"], "checks": {"secrets": "warn"}
      }]
    }\n`;
    const proposal = await formatInitProposal(
      createInitProposal(inspection, {
        ...rootOptions,
        configBefore: before,
      }),
    );
    const file = proposal.files[0]!;
    const resolve = policy(file.after);
    expect(resolve("formatting", ".zedbeerc.jsonc", "target").engine).toBe(
      "managed",
    );
    expect(resolve("formatting", "src/app.ts", "target").engine).toBe(
      "project",
    );
    expect(file.after).toContain("// Keep this existing override explanation.");
    expect(file.after).toBe(
      await format(file.after, {
        ...DEFAULT_FORMATTING_SETTINGS,
        parser: "json",
      }),
    );
    expect((await formatInitProposal(proposal)).files[0]).toEqual(file);
    const repeated = await formatInitProposal(
      createInitProposal(inspection, {
        ...rootOptions,
        configBefore: file.after,
      }),
    );
    expect(repeated.files[0]!.after).toBe(file.after);
  });
  it.each(["projects", "repository"] as const)(
    "preserves comments inside user overrides while replacing %s scope entries",
    async (formattingScope) => {
      const before = `{
  "schemaVersion": 2,
  "overrides": [
    {
      // Keep the docs policy rationale.
      "files": ["docs/**"],
      "checks": { "secrets": "warn" }
    },
    {
      "files": ["**"], "excludeFiles": ["old/**"],
      "checks": { "formatting": "off" }, "generated": "prettier-scope"
    },
    {
      /* Keep the tests policy rationale. */
      "files": ["tests/**"],
      "checks": { "formatting": "warn" }
    }
  ]
}\n`;
      const selected = {
        repositoryRoot: "/repo",
        profile: "recommended" as const,
        hook: "none" as const,
        formatting: "managed" as const,
        formattingScope,
        formattingScopeRoots: ["web"],
      };
      const proposal = await formatInitProposal(
        createInitProposal(inspection, { ...selected, configBefore: before }),
      );
      const after = proposal.files[0]!.after;
      expect(after).toContain("// Keep the docs policy rationale.");
      expect(after).toContain("/* Keep the tests policy rationale. */");
      const overrides = parse(after).overrides;
      expect(
        overrides.filter((entry: { generated?: string }) => !entry.generated),
      ).toEqual([
        { files: ["docs/**"], checks: { secrets: "warn" } },
        { files: ["tests/**"], checks: { formatting: "warn" } },
      ]);
      const generated = overrides.filter(
        (entry: { generated?: string }) => entry.generated === "prettier-scope",
      );
      if (formattingScope === "projects")
        expect(overrides[1]).toBe(generated[0]);
      expect(generated).toEqual(
        formattingScope === "projects"
          ? [
              {
                files: ["**"],
                excludeFiles: ["web/**"],
                checks: { formatting: "off" },
                generated: "prettier-scope",
              },
            ]
          : [],
      );
      expect(
        policy(after)("formatting", "tests/example.ts", "target").severity,
      ).toBe("warn");
      const repeated = await formatInitProposal(
        createInitProposal(inspection, { ...selected, configBefore: after }),
      );
      expect(repeated.files[0]!.after).toBe(after);
    },
  );
  it("keeps a standalone comment above a handwritten override when generated scope is removed", async () => {
    const before = `{
      "schemaVersion": 2,
      "overrides": [
        {"files":["**"],"excludeFiles":["web/**"],"checks":{"formatting":"off"},"generated":"prettier-scope"},
        // Explanation for the handwritten override.
        {"files":["docs/**"],"checks":{"formatting":"warn"}}
      ]
    }\n`;
    const proposal = await formatInitProposal(
      createInitProposal(inspection, {
        ...options,
        configBefore: before,
        formatting: "managed",
        formattingScope: "repository",
      }),
    );
    expect(proposal.files[0]!.after).toContain(
      "// Explanation for the handwritten override.",
    );
  });

  it("respects updated Prettier import precedence inside the generated slots", () => {
    const specific = {
      files: ["src/**"],
      excludeFiles: [],
      settings: { tabWidth: 4 },
    };
    const general = {
      files: ["**/*.ts"],
      excludeFiles: [],
      settings: { tabWidth: 6 },
    };
    const copied = {
      ...options,
      formatting: "copy" as const,
      configBefore:
        '{"schemaVersion":2,"overrides":[{"files":["docs/**"],"checks":{"lint":"warn"}}]}',
      formattingImport: {
        settings: {},
        overrides: [specific, general],
        limitations: [],
      },
    };
    const initial = createInitProposal(inspection, copied).files[0]!.after;
    const overrides = parse(initial).overrides;
    const before = JSON.stringify({
      ...parse(initial),
      overrides: [overrides[1], overrides[0], overrides[2]],
    });
    const after = createInitProposal(inspection, {
      ...copied,
      configBefore: before,
      formattingImport: {
        ...copied.formattingImport,
        overrides: [general, specific],
      },
    }).files[0]!.after;
    expect(
      parse(after).overrides.map(
        (entry: { files: string[] }) => entry.files[0],
      ),
    ).toEqual(["**/*.ts", "docs/**", "src/**"]);
    expect(
      policy(after)("formatting", "src/example.ts", "target"),
    ).toMatchObject({ settings: { tabWidth: 4 } });
  });

  it("tells the user what a settings copy left out", () => {
    const note = "The plugins option was not copied.";
    const { limitations } = createInitProposal(inspection, {
      ...options,
      formatting: "copy",
      formattingImport: { settings: {}, overrides: [], limitations: [note] },
    });
    expect(limitations).toContain(note);
  });

  it("keeps hand-written formatting settings when formatting is turned off", () => {
    const settings = { tabWidth: 4 };
    const { after } = createInitProposal(inspection, {
      ...options,
      formatting: "off",
      configBefore: JSON.stringify({
        schemaVersion: 2,
        checks: { formatting: { severity: "error", settings } },
      }),
    }).files[0]!;
    expect(settingsIn(after).checks.formatting).toEqual({
      severity: "off",
      settings,
    });
  });

  it("removes exclusions that an earlier settings copy added", () => {
    const copied = createInitProposal(inspection, {
      ...options,
      formatting: "copy",
      formattingImport: {
        settings: {},
        overrides: [],
        limitations: [],
        pathExclusions: [
          {
            syntax: "gitignore",
            basePath: ".",
            files: ["dist"],
            checks: ["formatting"],
            reason: "Copied from .prettierignore",
            generated: "prettier-copy",
          },
        ],
      },
    }).files[0]!.after;
    expect(settingsIn(copied).exclusions).toHaveLength(1);
    const { after } = createInitProposal(inspection, {
      ...options,
      formatting: "managed",
      configBefore: copied,
    }).files[0]!;
    expect(settingsIn(after).exclusions ?? []).toEqual([]);
  });

  it("uses project Prettier only in the folders that have it", () => {
    const { after } = createInitProposal(inspection, {
      ...options,
      formatting: "project",
      formattingRootProject: false,
      formattingProjectRoots: ["web"],
      configBefore: '{"schemaVersion":2}',
    }).files[0]!;
    expect(settingsIn(after).checks.formatting).toMatchObject({
      engine: "managed",
    });
  });

  it.each([
    ["pending", true],
    ["active", false],
  ] as const)("lists the next step of a %s hook: %s", (status, listed) => {
    const remediation = "Commit the prepare script.";
    const { limitations } = createInitProposal(inspection, {
      ...options,
      hookActivation: { status, message: "Hook.", remediation },
    });
    expect(limitations.includes(remediation)).toBe(listed);
  });

  it("formats nested generated configuration before its exact preview and hashes", async () => {
    const proposal = await formatInitProposal(
      createInitProposal(inspection, options),
    );
    const file = proposal.files[0]!;
    expect(file.after).toBe(
      await format(file.after, {
        ...DEFAULT_FORMATTING_SETTINGS,
        parser: "json",
      }),
    );
    expect(file.diff).toContain('+      "files": ["web/**"],');
    expect((await formatInitProposal(proposal)).files[0]).toEqual(file);
  });
  it("preserves JSONC comments and user policy when formatting updated setup", async () => {
    const before =
      '{\n // Keep this explanation\n "schemaVersion":2, "checks":{"secrets":"warn"}\n}\n';
    const proposal = await formatInitProposal(
      createInitProposal(inspection, { ...options, configBefore: before }),
    );
    expect(proposal.files[0]!.before).toBe(before);
    expect(proposal.files[0]!.after).toContain("// Keep this explanation");
    expect(parse(proposal.files[0]!.after).checks.secrets).toBe("warn");
  });
  it("limits formatting to detected folders while leaving other checks enabled", () => {
    const proposal = createInitProposal(inspection, {
      ...options,
      formattingScope: "projects",
      formattingScopeRoots: ["web"],
    });
    const resolve = policy(proposal.files[0]!.after);
    expect(resolve("formatting", "web/app.tsx", "target").severity).toBe(
      "error",
    );
    expect(
      resolve("formatting", "api/domain/xray/rules/AGENTS.md", "target")
        .severity,
    ).toBe("off");
    expect(resolve("lint", "api/example.ts", "target").severity).toBe("error");
  });
  it("restores repository scope on repeat setup and preserves user overrides", () => {
    const before = createInitProposal(inspection, {
      ...options,
      formattingScope: "projects",
      formattingScopeRoots: ["web"],
      configBefore:
        '{"schemaVersion":2,"overrides":[{"files":["docs/**"],"checks":{"secrets":"warn"}}]}',
    }).files[0]!.after;
    const proposal = createInitProposal(inspection, {
      ...options,
      configBefore: before,
      formattingScope: "repository",
      formattingScopeRoots: ["web"],
    });
    expect(
      policy(proposal.files[0]!.after)("formatting", "api/AGENTS.md", "target")
        .severity,
    ).toBe("error");
    expect(parse(proposal.files[0]!.after).overrides).toContainEqual({
      files: ["docs/**"],
      checks: { secrets: "warn" },
    });
  });
});
