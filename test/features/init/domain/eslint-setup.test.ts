import { applyInitProposal } from "#src/features/init/domain/apply-proposal.js";
import { hasProjectEslintTrust } from "#src/features/lint/data/project/trust.js";
import { createGitRepository } from "#test/helpers/git-repository.js";
import { describe, expect, it } from "vitest";
import { createInitProposal } from "#src/features/init/domain/proposal.js";
import type { RepositoryInspection } from "#src/core/project/types.js";

const inspection: RepositoryInspection = {
  snapshotRoot: "/repo",
  packageManager: "npm",
  lockfiles: [],
  workspaces: [
    {
      relativeRoot: ".",
      manifestPath: "package.json",
      sourceFiles: ["index.ts"],
      environments: ["typescript"],
      tsconfigPaths: [],
      dependencyDeclarations: [],
    },
  ],
};

const options = {
  repositoryRoot: "/repo",
  profile: "recommended" as const,
  hook: "none" as const,
};

describe("ESLint setup proposal", () => {
  it("keeps managed defaults and previews experimental project ownership", () => {
    expect(createInitProposal(inspection, options).eslintEngine).toBe(
      "managed",
    );
    const proposal = createInitProposal(inspection, {
      ...options,
      eslintEngine: "project",
    });
    expect(JSON.parse(proposal.files[0]!.after).checks.lint.engine).toBe(
      "project",
    );
    expect(proposal.eslintConflicts).toEqual([]);
    expect(proposal.projectEslintTrustRoots).toEqual(["."]);
    expect(proposal.limitations.join(" ")).toMatch(
      /experimental.*React.*accessibility/iu,
    );
    expect(proposal.projectEslintTrustConfirmed).not.toBe(true);
    expect(proposal.projectEslintMessagesConfirmed).not.toBe(true);
  });
  it("preserves existing project selection during repeated interactive setup", () => {
    const first = createInitProposal(inspection, {
      ...options,
      eslintEngine: "project",
    });
    const repeated = createInitProposal(inspection, {
      ...options,
      configBefore: first.files[0]!.after,
      checks: ["lint"],
    });
    expect(repeated.eslintEngine).toBe("project");
    expect(repeated.eslintConflicts).toEqual([]);
    expect(JSON.parse(repeated.files[0]!.after).checks.lint.engine).toBe(
      "project",
    );
  });
  it("previews a disabled lint conflict when a user deselects lint in existing project mode", () => {
    const first = createInitProposal(inspection, {
      ...options,
      eslintEngine: "project",
    });
    const repeated = createInitProposal(inspection, {
      ...options,
      configBefore: first.files[0]!.after,
      checks: [],
    });
    expect(JSON.parse(repeated.files[0]!.after).checks.lint).toMatchObject({
      engine: "project",
      severity: "off",
    });
    expect(repeated.eslintConflicts?.length).toBeGreaterThan(0);
  });
  it("preserves disabled lint and managed overrides for conflict review", () => {
    const before = JSON.stringify({
      schemaVersion: 2,
      checks: {
        lint: "off",
        reactAccessibility: { settings: { components: { Photo: "img" } } },
      },
    });
    const proposal = createInitProposal(inspection, {
      ...options,
      configBefore: before,
      checks: ["lint"],
      eslintEngine: "project",
    });
    expect(JSON.parse(proposal.files[0]!.after).checks.lint).toMatchObject({
      severity: "off",
      engine: "project",
    });
    expect(
      JSON.parse(proposal.files[0]!.after).checks.reactAccessibility.settings
        .components,
    ).toEqual({ Photo: "img" });
    expect(proposal.eslintConflicts?.length).toBeGreaterThan(0);
  });
  it("keeps execution consent separate from full diagnostic message consent", () => {
    const proposal = createInitProposal(inspection, {
      ...options,
      eslintEngine: "project",
      projectEslintTrustConfirmed: true,
      projectEslintMessagesConfirmed: false,
    });
    expect(proposal.projectEslintTrustConfirmed).toBe(true);
    expect(proposal.projectEslintMessagesConfirmed).not.toBe(true);
    expect(
      JSON.parse(proposal.files[0]!.after).reporting.projectEslintMessages,
    ).not.toBe("full");
    const full = createInitProposal(inspection, {
      ...options,
      eslintEngine: "project",
      projectEslintMessages: "full",
      projectEslintMessagesConfirmed: true,
    });
    expect(
      JSON.parse(full.files[0]!.after).reporting.projectEslintMessages,
    ).toBe("full");
    expect(full.projectEslintTrustConfirmed).not.toBe(true);
  });
  it("requires execution consent to apply and does not grant message permission implicitly", async () => {
    const repo = await createGitRepository("zedbee-init-eslint-");
    const proposal = createInitProposal(inspection, {
      ...options,
      repositoryRoot: repo.root,
      eslintEngine: "project",
    });
    await expect(applyInitProposal(proposal)).rejects.toThrow(
      /consent|trust/iu,
    );
    await expect(
      hasProjectEslintTrust(repo.root, ".", "execute"),
    ).resolves.toBe(false);
    await applyInitProposal({ ...proposal, projectEslintTrustConfirmed: true });
    await expect(
      hasProjectEslintTrust(repo.root, ".", "execute"),
    ).resolves.toBe(true);
    await expect(
      hasProjectEslintTrust(repo.root, ".", "messages"),
    ).resolves.toBe(false);
  });
});

it.each([false, true])(
  "validates an override-only project engine (conflict=%s)",
  async (conflict) => {
    const repo = await createGitRepository();
    const nested = {
      ...inspection,
      workspaces: [
        ...inspection.workspaces,
        {
          ...inspection.workspaces[0]!,
          relativeRoot: "web",
          manifestPath: "web/package.json",
          sourceFiles: ["web/index.ts"],
        },
      ],
    };
    const before = JSON.stringify({
      schemaVersion: 2,
      ...(conflict
        ? { checks: { lint: { typeInformation: "required" } } }
        : {}),
      overrides: [
        { files: ["web/**"], checks: { lint: { engine: "project" } } },
      ],
    });
    await repo.write(".zedbeerc.jsonc", before);
    const proposal = createInitProposal(nested, {
      ...options,
      repositoryRoot: repo.root,
      configBefore: before,
      projectEslintTrustConfirmed: true,
    });
    expect(proposal.projectEslintTrustRoots).toEqual(["web"]);
    expect(proposal.eslintEngine).toBe("project");
    if (conflict) {
      expect(proposal.eslintConflicts?.length).toBeGreaterThan(0);
      await expect(applyInitProposal(proposal)).rejects.toThrow();
      expect(await repo.read(".zedbeerc.jsonc")).toBe(before);
      expect(await hasProjectEslintTrust(repo.root, "web", "execute")).toBe(
        false,
      );
    } else {
      expect(proposal.eslintConflicts).toEqual([]);
    }
  },
);

/** The settings after running init again with another ESLint choice. */
function settingsAfter(
  settings: Record<string, unknown>,
  eslintEngine?: "managed" | "project",
) {
  const proposal = createInitProposal(inspection, {
    ...options,
    configBefore: JSON.stringify({ schemaVersion: 2, ...settings }),
    ...(eslintEngine === undefined ? { checks: ["lint"] } : { eslintEngine }),
  });
  return JSON.parse(proposal.files[0]!.after) as {
    checks: Record<string, unknown>;
    overrides: readonly { checks: { lint: { engine: string } } }[];
  };
}

const webUses = (engine: string) => ({
  overrides: [{ files: ["web/**"], checks: { lint: { engine } } }],
});

it.each(["project", "managed"] as const)(
  "choosing %s ESLint leaves no folder on the other choice's engine",
  (chosen) => {
    const { overrides } = settingsAfter(webUses("project"), chosen);
    expect(overrides[0]!.checks.lint.engine).toBe(chosen);
  },
);

it("keeps comments beside a React setting it does not change", () => {
  const proposal = createInitProposal(inspection, {
    ...options,
    eslintEngine: "project",
    configBefore: `{
  "schemaVersion": 2,
  "checks": {
    "reactCorrectness": {
      // ours
      "severity": "warn"
    }
  }
}
`,
  });
  expect(proposal.files[0]!.after).toContain("// ours");
});

it("adds no React settings when only one folder uses project ESLint", () => {
  const { checks } = settingsAfter(webUses("project"));
  expect(checks).not.toHaveProperty("reactCorrectness");
  expect(checks).not.toHaveProperty("reactAccessibility");
});
