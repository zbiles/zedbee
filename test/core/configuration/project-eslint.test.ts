import { describe, expect, it } from "vitest";
import { configFileSchema } from "../../../src/core/configuration/schema.js";
import { resolveConfig } from "../../../src/core/configuration/profiles.js";
import { resolveTargetPolicy } from "../../../src/core/configuration/target-policy.js";
import { assertProjectEslintConfiguration } from "../../../src/core/configuration/project-eslint.js";
import {
  managedPolicyScalarKeys,
  managedPolicyKeys,
} from "../../../src/core/configuration/settings-registry.js";
import { SettingsConflictError } from "../../../src/core/configuration/settings-conflict.js";
import type { CheckId } from "../../../src/core/catalog/check-ids.js";
import type { RepositoryInspection } from "../../../src/core/project/types.js";

const inspection: RepositoryInspection = {
  snapshotRoot: "/captured",
  packageManager: "npm",
  lockfiles: [],
  workspaces: [".", "packages/ui", "packages/api"].map((relativeRoot) => ({
    relativeRoot,
    manifestPath:
      relativeRoot === "." ? "package.json" : `${relativeRoot}/package.json`,
    sourceFiles: [
      relativeRoot === "." ? "src/app.js" : `${relativeRoot}/src/app.tsx`,
    ],
    tsconfigPaths: [],
    environments: [],
    dependencyDeclarations: [],
  })),
};

function config(value: unknown) {
  return resolveConfig(configFileSchema.parse(value));
}

function lint(value: unknown, relativeRoot = "packages/ui") {
  return resolveTargetPolicy(
    config(value),
    "lint",
    { id: relativeRoot, relativeRoot, kind: "workspace" },
    inspection,
  );
}

describe("project ESLint configuration", () => {
  it("keeps managed lint and redacted project messages as defaults", () => {
    const resolved = resolveConfig(undefined);
    expect(resolved.checks.lint).toMatchObject({
      engine: "managed",
      severity: "error",
    });
    expect(resolved.reporting.projectEslintMessages).toBe("redacted");
    expect(managedPolicyScalarKeys("lint")).toContain("engine");
    expect(managedPolicyKeys("lint")).toEqual(
      expect.arrayContaining(Object.keys(resolved.checks.lint)),
    );
    expect(
      config({ schemaVersion: 2, reporting: { projectEslintMessages: "full" } })
        .reporting.projectEslintMessages,
    ).toBe("full");
  });

  it("selects project ESLint for a whole workspace without changing check severities", () => {
    const input = {
      schemaVersion: 2,
      overrides: [
        { files: ["packages/ui/**"], checks: { lint: { engine: "project" } } },
      ],
    };
    expect(lint(input)).toMatchObject({ engine: "project", severity: "error" });
    expect(lint(input, "packages/api")).toMatchObject({
      engine: "managed",
      severity: "error",
    });
    const resolved = config(input);
    expect(resolved.checks.reactCorrectness.severity).toBe("error");
    expect(resolved.checks.reactAccessibility.severity).toBe("error");
  });

  it.each([
    { files: ["**/*.tsx"] },
    { files: ["packages/ui/src/**"] },
    { files: ["packages/*/**"] },
    { files: ["packages/ui/**"], excludeFiles: ["**/test/**"] },
  ])("rejects file-scoped engine selection: %j", (scope) => {
    expect(() =>
      lint({
        schemaVersion: 2,
        overrides: [{ ...scope, checks: { lint: { engine: "project" } } }],
      }),
    ).toThrow(/workspace|engine/iu);
  });

  it.each([
    { lint: { engine: "project", severity: "off" } },
    { lint: { engine: "project", rules: { "no-console": "warn" } } },
    { lint: { engine: "project", typeInformation: "when-available" } },
    { lint: { engine: "project" }, reactCorrectness: "off" },
    { lint: { engine: "project" }, reactAccessibility: { severity: "warn" } },
    {
      lint: { engine: "project" },
      reactCorrectness: { rules: { "react/prop-types": "off" } },
    },
    {
      lint: { engine: "project" },
      reactAccessibility: { settings: { components: { Photo: "img" } } },
    },
  ])(
    "rejects root conflicts instead of silently overriding user intent: %j",
    (checks) => {
      expect(() => config({ schemaVersion: 2, checks })).toThrow(
        /project|managed/iu,
      );
    },
  );

  it("stops only the checks that project ESLint can take over", () => {
    const conflicting = config({
      schemaVersion: 2,
      overrides: [
        { files: ["packages/ui/**"], checks: { lint: { engine: "project" } } },
        { files: ["packages/ui/src/generated/**"], checks: { lint: "off" } },
      ],
    });
    const policy = (checkId: CheckId) =>
      resolveTargetPolicy(
        conflicting,
        checkId,
        { id: ".", relativeRoot: ".", kind: "workspace" },
        inspection,
      );
    for (const checkId of [
      "lint",
      "reactCorrectness",
      "reactAccessibility",
    ] as const)
      expect(() => policy(checkId)).toThrow(SettingsConflictError);
    for (const checkId of ["secrets", "formatting", "types"] as const)
      expect(policy(checkId).severity).toBe("error");
  });

  it("ignores an engine override for a workspace that is gone", () => {
    const input = {
      schemaVersion: 2,
      overrides: [
        { files: ["packages/old/**"], checks: { lint: { engine: "project" } } },
      ],
    };
    expect(lint(input)).toMatchObject({ engine: "managed", severity: "error" });
  });

  it("rejects inherited and later matching managed overrides in a project workspace", () => {
    for (const overrides of [
      [
        { files: ["packages/ui/**"], checks: { lint: { engine: "project" } } },
        {
          files: ["packages/ui/src/**"],
          checks: { reactAccessibility: "off" },
        },
      ],
      [
        {
          files: ["packages/ui/src/**"],
          checks: { lint: { severity: "off" } },
        },
        { files: ["packages/ui/**"], checks: { lint: { engine: "project" } } },
      ],
      [
        {
          files: ["packages/ui/src/**"],
          checks: {
            reactCorrectness: { rules: { "react/prop-types": "warn" } },
          },
        },
        { files: ["packages/ui/**"], checks: { lint: { engine: "project" } } },
      ],
    ])
      expect(() => lint({ schemaVersion: 2, overrides })).toThrow(
        /project|managed/iu,
      );
  });

  it("rejects project-owned React exclusions but preserves independent and lint exclusions", () => {
    const entry = (checks: string[]) => ({
      files: ["packages/ui/src/**"],
      checks,
      reason: "Generated",
    });
    const checks = { lint: { engine: "project" } };
    expect(() =>
      lint({
        schemaVersion: 2,
        checks,
        exclusions: [entry(["reactAccessibility"])],
      }),
    ).toThrow(/exclusion|project/iu);
    expect(() =>
      lint({
        schemaVersion: 2,
        checks,
        exclusions: [entry(["formatting", "lint"])],
      }),
    ).not.toThrow();
  });

  it("honors an override that excludes the entire selected project workspace", () => {
    expect(() =>
      lint({
        schemaVersion: 2,
        overrides: [
          {
            files: ["packages/ui/**"],
            checks: { lint: { engine: "project" } },
          },
          {
            files: ["**"],
            excludeFiles: ["packages/ui/**"],
            checks: { reactAccessibility: "off" },
          },
        ],
      }),
    ).not.toThrow();
  });

  it("honors a later explicit lint severity when re-enabling a workspace", () => {
    expect(
      lint({
        schemaVersion: 2,
        checks: { lint: "off" },
        overrides: [
          {
            files: ["packages/ui/**"],
            checks: { lint: { engine: "project", severity: "error" } },
          },
        ],
      }),
    ).toMatchObject({ engine: "project", severity: "error" });
  });

  it("permits managed settings confined to another workspace and ordered return to managed mode", () => {
    const resolved = config({
      schemaVersion: 2,
      overrides: [
        { files: ["packages/ui/**"], checks: { lint: { engine: "project" } } },
        {
          files: ["packages/api/**"],
          checks: { reactAccessibility: { severity: "off" } },
        },
      ],
    });
    expect(() =>
      assertProjectEslintConfiguration(resolved, inspection),
    ).not.toThrow();
    expect(
      lint({
        schemaVersion: 2,
        overrides: [
          {
            files: ["packages/ui/**"],
            checks: { lint: { engine: "project" } },
          },
          {
            files: ["packages/ui/**"],
            checks: {
              lint: { engine: "managed", rules: { "no-console": "warn" } },
            },
          },
        ],
      }),
    ).toMatchObject({ engine: "managed", rules: { "no-console": "warn" } });
  });
});
