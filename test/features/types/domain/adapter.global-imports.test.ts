import { describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

const SETUP = "src/setup.ts";

/** Checks a change to the imports of a file that sets up global types. */
async function check(before: string, after: string) {
  const value = await fixtures();
  const { baseline, staged, live } = value;
  for (const fixture of [baseline, staged, live]) {
    await fixture.writeJson("package.json", {
      name: "fixture",
      private: true,
      dependencies: { matchers: "1.0.0", plain: "1.0.0" },
    });
    await fixture.writeJson("tsconfig.json", {
      compilerOptions: { strict: true, module: "nodenext", types: [] },
      include: ["src"],
    });
    await fixture.write(
      "src/reader.ts",
      "export const size = (value: Matchers): number => value.size;\n",
    );
  }
  for (const [name, types] of [
    [
      "matchers",
      "export {}; declare global { interface Matchers { size: 1 } }",
    ],
    ["plain", "export declare const plain: 1;"],
  ] as const) {
    await live.writeJson(`node_modules/${name}/package.json`, {
      name,
      version: "1.0.0",
      types: "index.d.ts",
    });
    await live.write(`node_modules/${name}/index.d.ts`, types);
  }
  await baseline.write(SETUP, before);
  await staged.write(SETUP, after);
  const result = await typescriptAdapter.collect(
    await context(value, changes(SETUP)),
  );
  return {
    scope: result.scopeReason,
    before: result.baselineObservations.map(({ location }) => location?.file),
    after: result.targetObservations.map(({ location }) => location?.file),
  };
}

describe("an import that brings in global types", () => {
  it("is missed by other files when it is removed", async () => {
    expect(
      await check('import "matchers";\n', "export const ready = 1;\n"),
    ).toEqual({ scope: "global", before: [], after: ["src/reader.ts"] });
  });

  it("can solve problems in other files when it is added", async () => {
    expect(
      await check("export const ready = 1;\n", 'import "matchers";\n'),
    ).toEqual({ scope: "global", before: [], after: [] });
  });

  it("does not widen the check for a package without global types", async () => {
    expect(
      await check("export const ready = 1;\n", 'import "plain";\n'),
    ).toMatchObject({ scope: undefined });
  });
});
