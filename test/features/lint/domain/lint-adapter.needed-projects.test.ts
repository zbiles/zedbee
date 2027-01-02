import { describe, expect, it, vi } from "vitest";
import { createSnapshotProgram } from "../../../../src/core/checks/compiler/host/compiler-host.js";
import { createLintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { changes, context, pair } from "./lint-adapter-fixture.js";

vi.mock("../../../../src/core/checks/compiler/host/compiler-host.js", {
  spy: true,
});

const FLOATING = `async function save(): Promise<void> {}
export function run(): void {
  save();
}
`;

/** Two projects: one for the app, one that also has the tests. */
async function lint(
  paths: readonly string[],
  files: Readonly<Record<string, string>>,
  when: "relevant" | "always" = "relevant",
) {
  const fixtures = await pair();
  for (const fixture of [fixtures.baseline, fixtures.staged, fixtures.live]) {
    await fixture.writeJson("tsconfig.json", {
      compilerOptions: { strict: true, types: [] },
      include: ["src"],
    });
    await fixture.writeJson("tsconfig.test.json", {
      compilerOptions: { strict: true, types: [] },
      include: ["src", "test"],
    });
    await fixture.write("src/app.ts", "export const app = 1;\n");
    await fixture.write("test/app.ts", "export const test = 1;\n");
  }
  for (const [path, source] of Object.entries(files))
    await fixtures.staged.write(path, source);
  const run = await context(
    fixtures,
    changes(
      paths.map((path) => ({
        path,
        status: "modified" as const,
        addedRanges: [{ start: 1, end: 4 }],
      })),
    ),
  );
  vi.mocked(createSnapshotProgram).mockClear();
  const { targetObservations } = await createLintAdapter().collect({
    ...run,
    policy: { ...run.policy, when },
  });
  const loaded = vi
    .mocked(createSnapshotProgram)
    .mock.calls.filter(
      ([{ snapshotRoot }]) =>
        snapshotRoot === run.targetInspection.snapshotRoot,
    ).length;
  return {
    loaded,
    found: targetObservations.map(
      ({ rule, location }) => `${location?.file} ${rule}`,
    ),
  };
}

const problemIn = (path: string) =>
  `${path} @typescript-eslint/no-floating-promises`;

describe("the TypeScript projects that lint loads", () => {
  it("are only the first when it has every changed file", async () => {
    expect(await lint(["src/app.ts"], { "src/app.ts": FLOATING })).toEqual({
      loaded: 1,
      found: [problemIn("src/app.ts")],
    });
  });

  it("go on until every changed file has one", async () => {
    expect(
      await lint(["src/app.ts", "test/app.ts"], {
        "src/app.ts": FLOATING,
        "test/app.ts": FLOATING,
      }),
    ).toEqual({
      loaded: 2,
      found: [problemIn("src/app.ts"), problemIn("test/app.ts")],
    });
  });

  it("are all of them when the whole workspace is checked", async () => {
    expect(
      await lint(["src/app.ts"], { "test/app.ts": FLOATING }, "always"),
    ).toEqual({ loaded: 2, found: [problemIn("test/app.ts")] });
  });
});
