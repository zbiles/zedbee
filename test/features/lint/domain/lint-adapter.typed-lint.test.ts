import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createLintAdapter,
  lintAdapter,
} from "../../../../src/features/lint/domain/lint-adapter.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { testFilePolicyResolver } from "../../../helpers/file-policy.js";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { composeExactFixes } from "../../../../src/features/fix/domain/exact-edits.js";
import { changes, pair, context } from "./lint-adapter-fixture.js";

describe("lintAdapter", () => {
  it("analyzes a Next-style project when generated type include directories are absent", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: {
          strict: true,
          jsx: "preserve",
          moduleResolution: "Bundler",
          module: "ESNext",
        },
        include: [
          "**/*.ts",
          "**/*.tsx",
          "next-env.d.ts",
          ".next/types/**/*.ts",
          ".next/dev/types/**/*.ts",
        ],
        exclude: ["node_modules"],
      });
      await fixture.write("next-env.d.ts", "export {};\n");
      await fixture.write("app/page.tsx", "export const title = 'Page';\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "app/page.tsx",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );
    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      baselineObservations: [],
      targetObservations: [],
    });
  });

  it("reads what an installed package marks as deprecated", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged, fixtures.live]) {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        dependencies: { sample: "1.0.0" },
      });
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
        },
        include: ["src"],
      });
    }
    await fixtures.live.writeJson("node_modules/sample/package.json", {
      name: "sample",
      version: "1.0.0",
      types: "index.d.ts",
    });
    await fixtures.live.write(
      "node_modules/sample/index.d.ts",
      "/** @deprecated Use next. */\nexport declare function old(): void;\n",
    );
    await fixtures.baseline.write("src/value.ts", "export {};\n");
    await fixtures.staged.write(
      "src/value.ts",
      'import { old } from "sample";\nold();\n',
    );
    const config = resolveConfig({
      schemaVersion: 2,
      profile: "recommended",
      checks: {
        lint: { rules: { "@typescript-eslint/no-deprecated": "error" } },
      },
    });
    const run = {
      ...(await context(
        fixtures,
        changes([
          {
            path: "src/value.ts",
            status: "modified",
            addedRanges: [{ start: 1, end: 2 }],
          },
        ]),
      )),
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config),
    };
    const { targetObservations } = await lintAdapter.collect(run);
    expect(targetObservations).toMatchObject([
      { rule: "@typescript-eslint/no-deprecated" },
    ]);
  });

  it("loads separate TypeScript projects in one repository workspace", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      for (const root of [".agents/tool", ".claude/tool"]) {
        await fixture.writeJson(`${root}/tsconfig.json`, {
          compilerOptions: {
            strict: true,
            target: "ES2022",
            module: "ES2022",
            moduleResolution: "Bundler",
          },
          include: ["src/**/*"],
        });
        await fixture.write(
          `${root}/src/value.ts`,
          "export const value: number = 1;\n",
        );
      }
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: ".agents/tool/src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    const adapter = createLintAdapter();
    const result = await adapter.collect(run);

    expect(result.baselineObservations).toEqual([]);
    expect(result.targetObservations).toEqual([]);
  });

  it("explains when typed lint cannot build a project for staged TypeScript", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.write("src/value.ts", "export const value: number = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPESCRIPT_CONFIG_TS5083",
      path: "tsconfig.json",
      snapshot: "staged",
      message: expect.stringContaining("TS5083"),
      remediation:
        "Add a tsconfig.json that covers these TypeScript files to Git, or turn off this check for them.",
      projectPaths: ["tsconfig.json"],
      diagnostic: {
        category: "startup",
        snapshot: "target",
        operation: "collect",
      },
    });
  });

  it("uses type-checked managed rules for staged TypeScript", async () => {
    const fixtures = await pair();
    const config = {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
      },
      include: ["src/**/*.ts"],
    };
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tsconfig.json", config);
      await fixture.write(
        "src/job.ts",
        "export async function job(): Promise<void> {}\nvoid job();\n",
      );
    }
    await fixtures.staged.write(
      "src/job.ts",
      [
        "export async function job(): Promise<void> {}",
        "job();",
        'const value: string = "ok"; const asserted = value!;',
        "[1].forEach(async () => { await job(); });",
        "export { asserted };",
        "",
      ].join("\n"),
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/job.ts",
          status: "modified",
          addedRanges: [{ start: 2, end: 3 }],
        },
      ]),
    );

    const collected = await lintAdapter.collect(run);

    expect(collected.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "@typescript-eslint/no-floating-promises",
          location: expect.objectContaining({
            file: "src/job.ts",
            startLine: 2,
          }),
        }),
        expect.objectContaining({
          rule: "@typescript-eslint/no-unnecessary-type-assertion",
          location: expect.objectContaining({
            file: "src/job.ts",
            startLine: 3,
          }),
        }),
        expect.objectContaining({
          rule: "@typescript-eslint/no-misused-promises",
          location: expect.objectContaining({
            file: "src/job.ts",
            startLine: 4,
          }),
        }),
      ]),
    );
  });

  it("accepts snapshot-contained local extends and project-reference paths", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("config/strict.json", {
        compilerOptions: { strict: true, target: "ES2022" },
      });
      await fixture.writeJson("packages/shared/tsconfig.json", {
        compilerOptions: { composite: true },
        files: [],
      });
      await fixture.writeJson("tsconfig.json", {
        extends: "./config/strict.json",
        references: [{ path: "packages/shared" }],
        include: ["src/**/*.ts"],
      });
      await fixture.write("src/value.ts", "export const value: number = 1;\n");
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      checkId: "lint",
      baselineObservations: [],
      targetObservations: [],
    });
  });

  it.each([
    ["missing", undefined],
    ["malformed", "{ not-json"],
    [
      "escaping extends",
      JSON.stringify({ extends: "../outside.json", include: ["src/**/*.ts"] }),
    ],
    [
      "package extends",
      JSON.stringify({
        extends: "@company/tsconfig",
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping reference",
      JSON.stringify({
        references: [{ path: "../outside" }],
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "absolute files entry",
      JSON.stringify({ files: ["/private/outside.ts"] }),
    ],
    [
      "drive include entry",
      JSON.stringify({ include: ["C:/outside/**/*.ts"] }),
    ],
    [
      "URL include entry",
      JSON.stringify({ include: ["file:///private/outside.ts"] }),
    ],
    [
      "backslash exclude entry",
      JSON.stringify({ include: ["src/**/*.ts"], exclude: ["..\\outside"] }),
    ],
    [
      "escaping baseUrl",
      JSON.stringify({
        compilerOptions: { baseUrl: "../outside" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping paths mapping",
      JSON.stringify({
        compilerOptions: { paths: { "@app/*": ["../outside/*"] } },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping typeRoots",
      JSON.stringify({
        compilerOptions: { typeRoots: ["../outside/types"] },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping rootDirs",
      JSON.stringify({
        compilerOptions: { rootDirs: ["src", "../outside"] },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping rootDir",
      JSON.stringify({
        compilerOptions: { rootDir: "../outside" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "absolute outDir",
      JSON.stringify({
        compilerOptions: { outDir: "/private/build" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "drive declarationDir",
      JSON.stringify({
        compilerOptions: { declarationDir: "C:/build" },
        include: ["src/**/*.ts"],
      }),
    ],
    [
      "escaping tsBuildInfoFile",
      JSON.stringify({
        compilerOptions: { tsBuildInfoFile: "../cache/build.tsbuildinfo" },
        include: ["src/**/*.ts"],
      }),
    ],
  ])("fails closed when typed lint has %s config", async (label, tsconfig) => {
    const fixtures = await pair();
    await fixtures.staged.write(
      "src/value.ts",
      "export const value: number = 1;\n",
    );
    if (tsconfig !== undefined)
      await fixtures.staged.write("tsconfig.json", `${tsconfig}\n`);
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code:
        label === "missing"
          ? "TYPESCRIPT_CONFIG_TS5083"
          : "TYPESCRIPT_CONFIG_INVALID",
      path: "tsconfig.json",
      snapshot: "staged",
    });
  });

  it("fails incomplete when a safe config cannot initialize typed lint for an inspected file", async () => {
    const fixtures = await pair();
    await fixtures.staged.writeJson("tsconfig.json", {
      compilerOptions: { strict: true },
      include: ["other/**/*.ts"],
    });
    await fixtures.staged.write("src/value.ts", "export const value = 1;\n");
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPED_LINT_PROJECT_MISMATCH",
      paths: ["src/value.ts"],
      projectPaths: ["tsconfig.json"],
    });
  });

  it("explains when typed lint cannot analyze every file in a mixed TypeScript workspace", async () => {
    const fixtures = await pair();
    const nestedConfig = {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ES2022",
        moduleResolution: "Bundler",
      },
      include: ["src/**/*"],
    };
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tools/tsconfig.json", nestedConfig);
      await fixture.write(
        "tools/src/value.ts",
        "export const value: number = 1;\n",
      );
      await fixture.write(
        "docs/config.mts",
        "export const title: string = 'Docs';\n",
      );
      await fixture.write(
        "docs/theme.ts",
        "export const theme: string = 'light';\n",
      );
    }
    const run = await context(
      fixtures,
      changes([
        {
          path: "docs/config.mts",
          status: "modified",
          addedRanges: [{ start: 1, end: 1 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPED_LINT_PROJECT_MISMATCH",
      message:
        "Zedbee found TypeScript files that are not included in any loaded TypeScript project. Typed lint stopped because unrelated project settings could produce inaccurate results.",
      path: "docs/config.mts",
      paths: ["docs/config.mts"],
      snapshot: "staged",
      projectPaths: ["tools/tsconfig.json"],
      remediation:
        'Add these files to "files" or "include" in the correct tsconfig.json. If they belong to another project, ensure Zedbee can find that project\'s tsconfig.json. If they are intentionally outside a project, set checks.lint.typeInformation to "when-available" for those files to run basic lint instead.',
    });
  });

  it("runs basic TypeScript lint only when uncovered files explicitly allow it", async () => {
    const fixtures = await pair();
    for (const fixture of [fixtures.baseline, fixtures.staged]) {
      await fixture.writeJson("tools/tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*"],
      });
      await fixture.write("tools/src/value.ts", "export const value = 1;\n");
      await fixture.write("docs/config.mts", "const unused = 1;\n");
    }
    const changeSet = changes([
      {
        path: "docs/config.mts",
        status: "modified",
        addedRanges: [{ start: 1, end: 1 }],
      },
    ]);
    const config = resolveConfig({
      schemaVersion: 2,
      overrides: [
        {
          files: ["docs/**"],
          checks: { lint: { typeInformation: "when-available" } },
        },
      ],
    });
    const run = {
      ...(await context(fixtures, changeSet)),
      config,
      policy: config.checks.lint,
      policyForFile: testFilePolicyResolver(config, changeSet),
    };

    const adapter = createLintAdapter();
    const result = await adapter.collect(run);

    expect(result.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "@typescript-eslint/no-unused-vars",
          location: expect.objectContaining({ file: "docs/config.mts" }),
        }),
      ]),
    );
    await expect(adapter.planFixes?.(run, [])).resolves.toEqual([]);
  });

  it.each([
    ["escaping relative", "../../outside.ts"],
    ["file URL", "file:///private/outside.ts"],
    ["network URL", "https://example.invalid/outside.ts"],
  ])("lints a file with an unreadable %s import", async (_label, specifier) => {
    const fixtures = await pair();
    await fixtures.staged.writeJson("tsconfig.json", {
      compilerOptions: { strict: true },
      include: ["src/**/*.ts"],
    });
    await fixtures.staged.write(
      "src/value.ts",
      `import { outside } from ${JSON.stringify(specifier)};\nexport const value = outside;\n`,
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 2 }],
        },
      ]),
    );

    // Its type is unknown, because nothing outside the snapshot was read.
    const { targetObservations } = await lintAdapter.collect(run);
    expect(targetObservations.map(({ rule }) => rule)).toContain(
      "@typescript-eslint/no-unsafe-assignment",
    );
  });

  it("uses the snapshot program for node and installed-package imports", async () => {
    const fixtures = await pair();
    await fixtures.live.symlink(
      join(process.cwd(), "node_modules"),
      "node_modules",
    );
    await fixtures.staged.writeJson("tsconfig.json", {
      compilerOptions: { strict: true },
      include: ["src/**/*.ts"],
    });
    await fixtures.staged.write(
      "src/value.ts",
      [
        'import type { Stats } from "node:fs";',
        'import type { Linter } from "eslint";',
        "export type Result = Stats | Linter.Config;",
        "",
      ].join("\n"),
    );
    const run = await context(
      fixtures,
      changes([
        {
          path: "src/value.ts",
          status: "added",
          addedRanges: [{ start: 1, end: 3 }],
        },
      ]),
    );

    await expect(lintAdapter.collect(run)).resolves.toMatchObject({
      checkId: "lint",
      targetObservations: [],
    });
  });

  it.each(["", "\uFEFF"])(
    "fixes the right text when a file starts with %j",
    async (marker) => {
      const fixtures = await pair();
      const source = `${marker}export function get(): number {\n  let total = 1;\n  return total;\n}\n`;
      for (const fixture of [fixtures.baseline, fixtures.staged])
        await fixture.writeJson("tsconfig.json", {
          compilerOptions: { strict: true, types: [] },
          include: ["src/**/*.ts"],
        });
      await fixtures.staged.write("src/get.ts", source);
      const run = await context(
        fixtures,
        changes([
          {
            path: "src/get.ts",
            status: "added",
            addedRanges: [{ start: 1, end: 4 }],
          },
        ]),
      );
      const { findings } = await observationCheckResult(
        "lint",
        await lintAdapter.collect(run),
        run,
        true,
      );
      const [candidate] = await lintAdapter.planFixes!(run, findings);
      if (candidate?.kind !== "exact-file") throw new Error("Expected a fix");
      expect(composeExactFixes(source, source, candidate.edits)).toBe(
        source.replace("let", "const"),
      );
    },
  );
});
