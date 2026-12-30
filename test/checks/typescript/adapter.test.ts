import { analyzeTypescriptSnapshots } from "../../helpers/typescript-snapshots.js";
import * as ts from "typescript";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import type { CheckRunContext } from "../../../src/checks/contract/adapter.js";
import { observationCheckResult } from "../../../src/checks/results/observation-result.js";
import { typescriptAdapter } from "../../../src/checks/typescript/adapter.js";
import { scopedProgramDiagnostics } from "../../../src/checks/typescript/collect-side.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import type { ChangeSet } from "../../../src/git/change-set.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import {
  createInspectionFixture,
  type InspectionFixture,
} from "../../project/fixture.js";
import { testFilePolicyResolver } from "../../helpers/file-policy.js";

const target = { id: ".", kind: "workspace" as const, relativeRoot: "." };

async function fixtures(): Promise<{
  baseline: InspectionFixture;
  staged: InspectionFixture;
  live: InspectionFixture;
}> {
  const [baseline, staged, live] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", { name: "fixture", private: true });
  }
  return { baseline, staged, live };
}

function changes(path = "src/value.ts", start = 1, end = start): ChangeSet {
  return {
    files: new Map([
      [
        path,
        { path, status: "modified" as const, addedRanges: [{ start, end }] },
      ],
    ]),
    isEmpty: false,
    containsAddedLine(file, line) {
      return file === path && line >= start && line <= end;
    },
  };
}

async function context(
  value: Awaited<ReturnType<typeof fixtures>>,
  changeSet = changes(),
): Promise<CheckRunContext> {
  const config = resolveConfig({ schemaVersion: 2, profile: "recommended" });
  return {
    repositoryRoot: value.live.root,
    changeSet,
    config,
    snapshots: {
      baselineDir: value.baseline.root,
      targetDir: value.staged.root,
      baselineRef: "HEAD",
      targetRef: "index",
      unsupportedEntries: [],
    },
    baselineInspection: await inspectRepository(value.baseline.root),
    targetInspection: await inspectRepository(value.staged.root),
    target,
    policy: config.checks.types,
    policyForFile: testFilePolicyResolver(config),
    signal: new AbortController().signal,
  };
}

describe("TypeScript observation adapter", () => {
  it("widens when an installed declaration carries a changed type into a global consumer", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        dependencies: { "type-bridge": "1.0.0" },
      });
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          baseUrl: ".",
          paths: { "@model": ["src/model.ts"] },
        },
        include: ["src"],
      });
      await fixture.write("src/model.ts", "export type Field = number;\n");
      await fixture.write("src/load.ts", 'import "type-bridge";\n');
      await fixture.write(
        "src/reader.ts",
        "export function use(x: AmbientBox): number { return x.value; }\n",
      );
    }
    await value.live.writeJson("node_modules/type-bridge/package.json", {
      name: "type-bridge",
      version: "1.0.0",
      types: "index.d.ts",
    });
    await value.live.write(
      "node_modules/type-bridge/index.d.ts",
      'import type { Field } from "@model"; declare global { interface AmbientBox { value: Field } }\n',
    );
    await value.staged.write("src/model.ts", "export type Field = string;\n");
    const result = await typescriptAdapter.collect(
      await context(value, changes("src/model.ts")),
    );
    expect(result).toMatchObject({
      scopeReason: "global",
      targetObservations: expect.arrayContaining([
        expect.objectContaining({
          rule: "typescript/TS2322",
          location: expect.objectContaining({ file: "src/reader.ts" }),
        }),
      ]),
    });
  });

  it("follows affected types through installed declarations back into local callers", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        dependencies: { "type-bridge": "1.0.0" },
      });
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: {
          strict: true,
          module: "ESNext",
          moduleResolution: "Bundler",
          types: [],
          baseUrl: ".",
          paths: { "@model": ["src/model.ts"] },
        },
        include: ["src"],
      });
      await fixture.write("src/model.ts", "export type Field = number;\n");
      await fixture.write(
        "src/reader.ts",
        'import type { Box } from "type-bridge"; export function use(x: Box): number { return x.value; }\n',
      );
    }
    await value.live.writeJson("node_modules/type-bridge/package.json", {
      name: "type-bridge",
      version: "1.0.0",
      types: "index.d.ts",
    });
    await value.live.write(
      "node_modules/type-bridge/index.d.ts",
      'import type { Field } from "@model"; export interface Box { value: Field }\n',
    );
    await value.staged.write("src/model.ts", "export type Field = string;\n");
    const result = await typescriptAdapter.collect(
      await context(value, changes("src/model.ts")),
    );
    expect(result.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "typescript/TS2322",
        location: expect.objectContaining({ file: "src/reader.ts" }),
      }),
    );
  });

  it("finds an unchanged global consumer when an imported augmentation changes", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src"],
      });
      await fixture.write("src/flags-type.ts", "export type Field = number;\n");
      await fixture.write(
        "src/global.ts",
        'import type { Field } from "./flags-type"; declare global { interface ReviewFlags { value: Field } }\n',
      );
      await fixture.write(
        "src/reader.ts",
        "export const read = (flags: ReviewFlags): number => flags.value;\n",
      );
    }
    await value.staged.write(
      "src/flags-type.ts",
      "export type Field = string;\n",
    );
    const result = await typescriptAdapter.collect(
      await context(value, changes("src/flags-type.ts")),
    );
    expect(result.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "typescript/TS2322",
        location: expect.objectContaining({ file: "src/reader.ts" }),
      }),
    );
  });

  it("requests semantic diagnostics only for selected source files", () => {
    const program = ts.createProgram(["src/value.ts", "src/unrelated.ts"], {});
    const visited: string[] = [];
    const fake = Object.create(program) as ts.Program;
    fake.getSourceFiles = () => [
      ts.createSourceFile(
        "/snapshot/src/value.ts",
        "export const x = 1",
        ts.ScriptTarget.Latest,
      ),
      ts.createSourceFile(
        "/snapshot/src/unrelated.ts",
        "export const y = 1",
        ts.ScriptTarget.Latest,
      ),
    ];
    fake.getOptionsDiagnostics = () => [];
    fake.getGlobalDiagnostics = () => [];
    fake.getSyntacticDiagnostics = () => [];
    fake.getSemanticDiagnostics = (source) => {
      if (source) visited.push(source.fileName);
      return [];
    };
    fake.getDeclarationDiagnostics = () => [];
    scopedProgramDiagnostics(fake, "/snapshot", new Set(["src/value.ts"]));
    expect(visited).toEqual(["/snapshot/src/value.ts"]);
  });

  it("checks a sibling tools project using its own compiler options", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src"],
      });
      await fixture.writeJson("tsconfig.tools.json", {
        compilerOptions: { strict: true },
        include: ["tools"],
      });
      await fixture.write("src/value.ts", "export const value = 1;\n");
      await fixture.write(
        "tools/build.ts",
        "export const build: number = 1;\n",
      );
    }
    await value.staged.write(
      "tools/build.ts",
      'export const build: number = "wrong";\n',
    );
    const collected = await typescriptAdapter.collect(
      await context(value, changes("tools/build.ts")),
    );
    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "typescript/TS2322",
        location: expect.objectContaining({ file: "tools/build.ts" }),
      }),
    );
  });

  it("does not promote an inherited base config into a source project", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.base.json", {
        compilerOptions: { strict: true },
      });
      await fixture.writeJson("tsconfig.json", {
        extends: "./tsconfig.base.json",
        include: ["src"],
      });
      await fixture.write("src/value.ts", "export const value = 1;\n");
      await fixture.write(
        "tools/build.ts",
        "export const build: number = 1;\n",
      );
    }
    await expect(
      typescriptAdapter.collect(
        await context(value, changes("tools/build.ts")),
      ),
    ).rejects.toMatchObject({
      code: "TYPESCRIPT_PROJECT_MISMATCH",
      paths: ["tools/build.ts"],
      projectPaths: ["tsconfig.json"],
    });
  });

  it("reports requested files excluded by every project as incomplete", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", { files: [], references: [] });
      await fixture.write(
        "src/value.ts",
        'export const value: number = "wrong";\n',
      );
    }
    await expect(
      typescriptAdapter.collect(await context(value)),
    ).rejects.toMatchObject({
      name: "CheckIncompleteError",
      code: "TYPESCRIPT_PROJECT_MISMATCH",
      paths: ["src/value.ts"],
      snapshot: "last-commit",
      projectPaths: ["tsconfig.json"],
    });
  });

  it.each([
    {
      config: {
        compilerOptions: { privateSourceSecret: true },
        include: ["src"],
      },
      code: "TS5023",
    },
    {
      config: { extends: "./privateSourceSecret.json", include: ["src"] },
      code: "TS5083",
    },
  ])(
    "preserves safe config diagnostics for $code on the failing snapshot",
    async ({ config, code }) => {
      const value = await fixtures();
      for (const fixture of [value.baseline, value.staged]) {
        await fixture.writeJson("tsconfig.json", { include: ["src"] });
        await fixture.write("src/value.ts", "export const value = 1;\n");
      }
      await value.staged.writeJson("tsconfig.json", config);
      const error = await typescriptAdapter
        .collect(await context(value))
        .catch((error: unknown) => error);
      expect(error).toMatchObject({
        name: "CheckIncompleteError",
        code: `TYPESCRIPT_CONFIG_${code}`,
        path: "tsconfig.json",
        snapshot: "staged",
        diagnostic: {
          checkId: "types",
          snapshot: "target",
          category: "startup",
        },
      });
      expect(JSON.stringify(error)).not.toContain("privateSourceSecret");
      expect(JSON.stringify(error)).not.toContain(value.staged.root);
    },
  );

  it.each(["extends", "references"] as const)(
    "identifies a failing nested %s configuration without source prose",
    async (kind) => {
      const value = await fixtures();
      for (const fixture of [value.baseline, value.staged]) {
        await fixture.writeJson("tsconfig.json", {
          include: ["src"],
          ...(kind === "extends"
            ? { extends: "./config/project.json" }
            : { references: [{ path: "./config/project.json" }] }),
        });
        await fixture.writeJson("config/project.json", {
          compilerOptions: { composite: true },
          include: ["../src"],
        });
        await fixture.write("src/value.ts", "export const value = 1;\n");
      }
      await value.staged.writeJson("config/project.json", {
        compilerOptions: { privateOptionSecret: true, composite: true },
        include: ["../src"],
      });
      const error = await typescriptAdapter
        .collect(await context(value))
        .catch((error: unknown) => error);
      expect(error).toMatchObject({
        code: "TYPESCRIPT_CONFIG_TS5023",
        path: "config/project.json",
        snapshot: "staged",
      });
      expect(JSON.stringify(error)).not.toContain("privateOptionSecret");
    },
  );

  it("skips an empty relevant delta but honors always scheduling", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.write("src/value.ts", "export const value = 1;\n");
    }
    const run = await context(value, {
      files: new Map(),
      isEmpty: true,
      containsAddedLine: () => false,
    });
    expect(await typescriptAdapter.inspect(run)).toMatchObject({
      applies: false,
    });
    const always = {
      ...run,
      config: {
        ...run.config,
        checks: {
          ...run.config.checks,
          types: { ...run.config.checks.types, when: "always" as const },
        },
      },
    };
    expect(await typescriptAdapter.inspect(always)).toMatchObject({
      applies: true,
      requiresBaseline: true,
      targets: [{ id: ".", kind: "workspace", relativeRoot: "." }],
    });
  });

  it("reports the staged type error even when the live working-tree file is clean", async () => {
    const observations = await analyzeTypescriptSnapshots({
      baseline: { "src/value.ts": "export const value: number = 1;" },
      target: { "src/value.ts": 'export const value: number = "staged";' },
      live: { "src/value.ts": "export const value: number = 2;" },
    });

    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rule: "typescript/TS2322",
          location: expect.objectContaining({ file: "src/value.ts" }),
        }),
      ]),
    );
  });

  it("suppresses baseline debt but reports a new target diagnostic", async () => {
    const observations = await analyzeTypescriptSnapshots({
      baseline: {
        "src/existing.ts": 'const existing: number = "debt";',
        "src/new.ts": "export const value = 1;",
      },
      target: {
        "src/existing.ts": 'const existing: number = "debt";',
        "src/new.ts": 'export const value: number = "new debt";',
      },
    });

    expect(observations).toHaveLength(1);
    expect(observations[0]).toMatchObject({
      rule: "typescript/TS2322",
      location: {
        file: "src/new.ts",
        startLine: 1,
        startColumn: 14,
        endLine: 1,
        endColumn: 19,
      },
    });
  });

  it("reports a new project-level unresolved-module diagnostic", async () => {
    const observations = await analyzeTypescriptSnapshots({
      baseline: { "src/main.ts": "export {};" },
      target: {
        "src/main.ts":
          'import type { Missing } from "missing-zedbee-package"; export type Result = Missing;',
      },
    });

    expect(observations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "typescript/TS2307" }),
      ]),
    );
  });

  it("collects from staged snapshots and leaves a clean live edit invisible", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.write(
        "tsconfig.json",
        '{ "compilerOptions": { "strict": true }, // JSONC\n "include": ["src/**/*.ts"] }\n',
      );
    }
    await value.baseline.write(
      "src/value.ts",
      "export const value: number = 1;\n",
    );
    await value.staged.write(
      "src/value.ts",
      'export const value: number = "staged";\n',
    );
    await value.live.write("src/value.ts", "export const value: number = 2;\n");
    const run = await context(value);

    const applicability = await typescriptAdapter.inspect(run);
    expect(applicability).toMatchObject({
      applies: true,
      requiresBaseline: true,
    });
    const collected = await typescriptAdapter.collect(run);

    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "typescript/TS2322",
        location: expect.objectContaining({
          file: "src/value.ts",
          startLine: 1,
        }),
      }),
    );
  });

  it("expands a common directory-only tsconfig include", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true, target: "ES2022" },
        include: ["src"],
      });
      await fixture.write(
        "src/value.ts",
        "export const value: string = 'ok';\n",
      );
    }
    await value.staged.write(
      "src/value.ts",
      "export const value: string = 42;\n",
    );
    const run = await context(value);

    await expect(typescriptAdapter.collect(run)).resolves.toMatchObject({
      targetObservations: [
        expect.objectContaining({ rule: "typescript/TS2322" }),
      ],
    });
  });

  it("keeps baseline debt unattributed and attributes only the changed-line error", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*.ts"],
      });
    }
    await value.baseline.write(
      "src/value.ts",
      'const old: number = "debt";\nexport { old };\n',
    );
    await value.staged.write(
      "src/value.ts",
      'const old: number = "debt";\nconst added: number = "new";\nexport { old, added };\n',
    );
    const run = await context(value, changes("src/value.ts", 2));
    const collected = await typescriptAdapter.collect(run);
    const result = await observationCheckResult("types", collected, run, true);

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([
      expect.objectContaining({
        rule: "typescript/TS2322",
        location: expect.objectContaining({ startLine: 2 }),
      }),
    ]);
  });

  it("attributes new errors on unchanged references after an exported declaration is renamed", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*.ts", "src/**/*.tsx"],
      });
      await fixture.write(
        "src/summarize.ts",
        "export const advisoryLabel = () => 'label';\n\nexport const label = advisoryLabel();\n",
      );
      await fixture.write(
        "src/shape-evidence.tsx",
        "import { advisoryLabel } from './summarize';\nexport const evidence = advisoryLabel();\n",
      );
      await fixture.write(
        "src/summarize.test.ts",
        "import { advisoryLabel } from './summarize';\nexport const testLabel = advisoryLabel();\n",
      );
      await fixture.write(
        "src/existing.ts",
        'export const existing: number = "debt";\n',
      );
    }
    await value.staged.write(
      "src/summarize.ts",
      "export const advisoryLabelRenamed = () => 'label';\n\nexport const label = advisoryLabel();\n",
    );
    const run = await context(value, changes("src/summarize.ts", 1));
    const collected = await typescriptAdapter.collect(run);

    expect(collected.targetObservations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rule: "typescript/TS2304" }),
        expect.objectContaining({ rule: "typescript/TS2305" }),
      ]),
    );
    const result = await observationCheckResult("types", collected, run, true);
    expect(
      result.findings
        .filter((finding) => finding.attribution.staged)
        .map((finding) => ({
          rule: finding.rule,
          file: finding.location?.file,
          line: finding.location?.startLine,
        })),
    ).toEqual([
      { rule: "typescript/TS2305", file: "src/shape-evidence.tsx", line: 1 },
      { rule: "typescript/TS2305", file: "src/summarize.test.ts", line: 1 },
      { rule: "typescript/TS2304", file: "src/summarize.ts", line: 3 },
    ]);
  });

  it("keeps baseline errors non-blocking when an unrelated insertion moves their lines", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*.ts"],
      });
    }
    await value.baseline.write(
      "src/value.ts",
      'export const existing: number = "debt";\n',
    );
    await value.staged.write(
      "src/value.ts",
      'export const added = 1;\nexport const existing: number = "debt";\n',
    );
    const run = await context(value, changes("src/value.ts", 1));
    const collected = await typescriptAdapter.collect(run);
    const result = await observationCheckResult("types", collected, run, true);

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([]);
  });

  it.each([
    {
      name: "adding a required function parameter",
      before: "export function advisoryLabel() { return 'label'; }\n",
      after:
        "export function advisoryLabel(required: string) { return required; }\n",
      caller:
        "import { advisoryLabel } from './summarize';\nexport const label = advisoryLabel();\n",
      rule: "typescript/TS2554",
      line: 2,
      addedLines: true,
    },
    {
      name: "adding a required type property",
      before: "export interface Advisory { label: string }\n",
      after: "export interface Advisory { label: string; rank: number }\n",
      caller:
        "import type { Advisory } from './summarize';\nexport const advisory: Advisory = { label: 'label' };\n",
      rule: "typescript/TS2741",
      line: 2,
      addedLines: true,
    },
    {
      name: "deleting an export without adding a line",
      before:
        "export const advisoryLabel = () => 'label';\nexport const remaining = 1;\n",
      after: "export const remaining = 1;\n",
      caller:
        "import { advisoryLabel } from './summarize';\nexport const label = advisoryLabel();\n",
      rule: "typescript/TS2305",
      line: 1,
      addedLines: false,
    },
    {
      name: "deleting the imported file",
      before: "export const advisoryLabel = () => 'label';\n",
      after: undefined,
      caller:
        "import { advisoryLabel } from './summarize';\nexport const label = advisoryLabel();\n",
      rule: "typescript/TS2307",
      line: 1,
      addedLines: false,
    },
  ])("reports errors in unchanged files after $name", async (scenario) => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*.ts", "src/**/*.tsx"],
      });
      await fixture.write("src/shape-evidence.tsx", scenario.caller);
      await fixture.write("src/summarize.test.ts", scenario.caller);
      await fixture.write(
        "src/existing.ts",
        'export const existing: number = "debt";\n',
      );
    }
    await value.baseline.write("src/summarize.ts", scenario.before);
    if (scenario.after !== undefined)
      await value.staged.write("src/summarize.ts", scenario.after);
    const changeSet: ChangeSet = {
      files: new Map([
        [
          "src/summarize.ts",
          {
            path: "src/summarize.ts",
            status: scenario.after === undefined ? "deleted" : "modified",
            addedRanges: scenario.addedLines ? [{ start: 1, end: 1 }] : [],
          },
        ],
      ]),
      isEmpty: false,
      containsAddedLine: (path, line) =>
        scenario.addedLines && path === "src/summarize.ts" && line === 1,
    };
    const run = await context(value, changeSet);
    expect(await typescriptAdapter.inspect(run)).toMatchObject({
      applies: true,
      targets: [target],
    });
    const collected = await typescriptAdapter.collect(run);
    const result = await observationCheckResult("types", collected, run, true);

    expect(
      result.findings
        .filter((finding) => finding.attribution.staged)
        .map((finding) => ({
          rule: finding.rule,
          file: finding.location?.file,
          line: finding.location?.startLine,
        })),
    ).toEqual([
      {
        rule: scenario.rule,
        file: "src/shape-evidence.tsx",
        line: scenario.line,
      },
      {
        rule: scenario.rule,
        file: "src/summarize.test.ts",
        line: scenario.line,
      },
    ]);
  });

  it("reports a changed diagnostic even when its TypeScript code and location match baseline debt", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*.ts"],
      });
    }
    await value.baseline.write(
      "src/value.ts",
      'export const value: number = "debt";\n',
    );
    await value.staged.write(
      "src/value.ts",
      "export const value: number = false;\n",
    );
    const run = await context(value);
    const collected = await typescriptAdapter.collect(run);
    const result = await observationCheckResult("types", collected, run, true);

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([
      expect.objectContaining({
        rule: "typescript/TS2322",
        message: "Type '[source]' is not assignable to type '[source]'.",
      }),
    ]);
  });

  it.each([
    {
      name: "a trailing comment",
      before: 'export const existing: number = "debt";\n',
      after: 'export const existing: number = "debt"; // comment\n',
    },
    {
      name: "a final newline",
      before: 'export const existing: number = "debt";',
      after: 'export const existing: number = "debt";\n',
    },
  ])(
    "keeps existing diagnostics non-blocking after adding $name",
    async ({ before, after }) => {
      const value = await fixtures();
      for (const fixture of [value.baseline, value.staged]) {
        await fixture.writeJson("tsconfig.json", {
          compilerOptions: { strict: true },
          include: ["src/**/*.ts"],
        });
      }
      await value.baseline.write("src/value.ts", before);
      await value.staged.write("src/value.ts", after);
      const run = await context(value);
      const result = await observationCheckResult(
        "types",
        await typescriptAdapter.collect(run),
        run,
        true,
      );

      expect(
        result.findings.filter((finding) => finding.attribution.staged),
      ).toEqual([]);
    },
  );

  it("keeps existing diagnostics non-blocking after a pure file rename", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src/**/*.ts"],
      });
    }
    await value.baseline.write(
      "src/old.ts",
      'export const existing: number = "debt";\n',
    );
    await value.staged.write(
      "src/new.ts",
      'export const existing: number = "debt";\n',
    );
    const changeSet: ChangeSet = {
      files: new Map([
        [
          "src/new.ts",
          {
            path: "src/new.ts",
            previousPath: "src/old.ts",
            status: "renamed",
            addedRanges: [],
          },
        ],
      ]),
      isEmpty: false,
      containsAddedLine: () => false,
    };
    const run = await context(value, changeSet);
    const result = await observationCheckResult(
      "types",
      await typescriptAdapter.collect(run),
      run,
      true,
    );

    expect(
      result.findings.filter((finding) => finding.attribution.staged),
    ).toEqual([]);
  });

  it("reads local extends and project references as inert snapshot JSON and never emits", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("config/base.json", {
        compilerOptions: { strict: true, outDir: "../dist" },
      });
      await fixture.writeJson("packages/shared/tsconfig.json", {
        compilerOptions: { composite: true },
        files: [],
      });
      await fixture.write(
        "tsconfig.json",
        [
          "{",
          "  // loaders are never executed",
          '  "extends": "./config/base.json",',
          '  "references": [{ "path": "./packages/shared" }],',
          '  "include": ["src/**/*.ts"]',
          "}",
          "",
        ].join("\n"),
      );
      await fixture.write("src/value.ts", "export const value: number = 1;\n");
    }
    const run = await context(value);

    await expect(typescriptAdapter.collect(run)).resolves.toMatchObject({
      checkId: "types",
      targetObservations: [],
    });
    await expect(
      access(join(value.staged.root, "dist", "value.js")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      access(join(value.staged.root, "tsconfig.tsbuildinfo")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("analyzes referenced project source instead of merely validating its config", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        references: [{ path: "./packages/shared" }],
        include: ["src/**/*.ts"],
      });
      await fixture.writeJson("packages/shared/tsconfig.json", {
        compilerOptions: { composite: true, strict: true },
        include: ["src/**/*.ts"],
      });
      await fixture.write("src/main.ts", "export {};\n");
      await fixture.write(
        "packages/shared/src/value.ts",
        "export const value: number = 1;\n",
      );
    }
    await value.staged.write(
      "packages/shared/src/value.ts",
      'export const value: number = "staged";\n',
    );
    const run = await context(
      value,
      changes("packages/shared/src/value.ts", 1),
    );

    const collected = await typescriptAdapter.collect(run);

    expect(collected.targetObservations).toContainEqual(
      expect.objectContaining({
        rule: "typescript/TS2322",
        location: expect.objectContaining({
          file: "packages/shared/src/value.ts",
          startLine: 1,
        }),
      }),
    );
  });
});
