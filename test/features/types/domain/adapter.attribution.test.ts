import { changeSetOf } from "../../../helpers/change-set.js";
import { analyzeTypescriptSnapshots } from "../../../helpers/typescript-snapshots.js";
import { describe, expect, it } from "vitest";
import { observationCheckResult } from "../../../../src/features/check-engine/domain/results/observation-result.js";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";

import type { ChangeSet } from "../../../../src/core/git/change-set.js";
import { target, fixtures, changes, context } from "./adapter-fixture.js";

describe("TypeScript observation adapter", () => {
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

  it.each([
    ["is left alone for a commit", false, []],
    ["is still checked for a base comparison", true, ["src/value.ts"]],
  ])(
    "the old side of clean code %s",
    async (_, baseComparison, checkedFiles) => {
      const value = await fixtures();
      for (const fixture of [value.baseline, value.staged, value.live]) {
        await fixture.writeJson("tsconfig.json", {
          compilerOptions: { strict: true, noEmit: true },
          include: ["src/**/*.ts"],
        });
      }
      await value.baseline.write(
        "src/value.ts",
        "export const value: number = 'old problem';\n",
      );
      await value.staged.write("src/value.ts", "export const value = 1;\n");
      const { baselineObservations, targetObservations } =
        await typescriptAdapter.collect({
          ...(await context(value)),
          baseComparison,
        });
      expect(targetObservations).toEqual([]);
      expect(
        baselineObservations.map(({ location }) => location?.file),
      ).toEqual(checkedFiles);
    },
  );

  it("knows an old problem whose wording depends on the files checked before it", async () => {
    const value = await fixtures();
    // TypeScript lists a union in the order it first met the members, so
    // checking only the file with the problem would word it differently.
    const first = 'export const first: "zebra" | "apple" = "zebra";\n';
    const old =
      'const count = Number("1");\nexport const pick: "apple" | "zebra" = count;\n';
    for (const [fixture, comment] of [
      [value.baseline, ""],
      [value.staged, "// comment\n"],
    ] as const) {
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { strict: true },
        include: ["src"],
      });
      await fixture.write("src/a-first.ts", first + comment);
      await fixture.write("src/b-app.ts", old + comment);
    }
    const run = await context(
      value,
      changeSetOf(
        ["src/a-first.ts", "src/b-app.ts"].map((path) => ({
          path,
          status: "modified",
          addedRanges: [{ start: 3, end: 3 }],
        })),
      ),
    );
    const { findings } = await observationCheckResult(
      "types",
      await typescriptAdapter.collect(run),
      run,
      true,
    );
    expect(findings.map(({ attribution }) => attribution.staged)).toEqual([
      false,
    ]);
  });

  const project = (...include: readonly string[]) => ({
    compilerOptions: { strict: true, noEmit: true, types: [] },
    include,
  });
  const broken = "export const value: number = 'text';\n";

  it("reports a problem once when two projects include its file", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("tsconfig.json", project("src"));
      await fixture.writeJson("tsconfig.test.json", project("src", "test"));
      await fixture.write("test/value.ts", "export {};\n");
      await fixture.write("src/value.ts", "export const value = 1;\n");
    }
    await value.staged.write("src/value.ts", broken);

    const { targetObservations } = await typescriptAdapter.collect(
      await context(value),
    );
    expect(targetObservations.map(({ rule }) => rule)).toEqual([
      "typescript/TS2322",
    ]);
  });

  it("keeps an old problem old when another project starts including its file", async () => {
    const value = await fixtures();
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("tsconfig.json", project("src"));
      await fixture.write("src/value.ts", broken);
    }
    await value.staged.writeJson("tsconfig.test.json", project("src", "test"));
    const run = await context(value, changes("tsconfig.test.json"));

    const { findings } = await observationCheckResult(
      "types",
      await typescriptAdapter.collect(run),
      run,
      true,
    );
    expect(findings.map(({ attribution }) => attribution.staged)).toEqual([
      false,
    ]);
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
});
