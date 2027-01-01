import { analyzeTypescriptSnapshots } from "../../../helpers/typescript-snapshots.js";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";

import { scopedProgramDiagnostics } from "../../../../src/features/types/domain/collect-side.js";
import { fixtures, changes, context } from "./adapter-fixture.js";

describe("TypeScript observation adapter", () => {
  it("counts an import used only in a {@link} comment, as tsc does", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true, noUnusedLocals: true, types: [] },
        include: ["src"],
      });
      await fixture.write(
        "src/model.ts",
        "export type Linked = 1;\nexport type Typed = 2;\n",
      );
    }
    await value.staged.write(
      "src/value.ts",
      `import type { Linked, Typed } from "./model";
/** See {@link Linked}. */
export const first = 1;
/** @type {Typed} */
export const second = 2;
`,
    );
    const { targetObservations } = await typescriptAdapter.collect(
      await context(value, changes("src/value.ts", 1, 5)),
    );
    expect(
      targetObservations.map(({ location }) => location?.startColumn),
    ).toEqual(["import type { Linked, T".length]);
  });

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
    scopedProgramDiagnostics(
      fake,
      "/snapshot",
      (path) => path === "src/value.ts",
    );
    expect(visited).toEqual(["/snapshot/src/value.ts"]);
  });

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
});
