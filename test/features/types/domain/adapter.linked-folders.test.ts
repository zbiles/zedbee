import { beforeEach, describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

const MAIN = "app/src/main.ts";
const SHARED = "shared/index.ts";

let value: Awaited<ReturnType<typeof fixtures>>;

/** An `app` whose `src/shared` is a link to a folder outside it. */
beforeEach(async () => {
  value = await fixtures();
  for (const fixture of [value.baseline, value.staged, value.live]) {
    await fixture.writeJson("app/package.json", { name: "app" });
    await fixture.writeJson("app/tsconfig.json", {
      compilerOptions: {
        strict: true,
        module: "ESNext",
        moduleResolution: "Bundler",
        types: [],
      },
      include: ["src"],
    });
    await fixture.write(MAIN, "export {};\n");
    await fixture.write(SHARED, 'export { width } from "./width";\n');
    await fixture.write("shared/width.ts", "export const width: number = 1;\n");
    await fixture.write("shared/global.d.ts", "declare const DEPTH: number;\n");
    await fixture.symlink("../../shared", "app/src/shared");
  }
});

async function checkApp(...changed: readonly string[]) {
  const { targetObservations } = await typescriptAdapter.collect({
    ...(await context(value, changes(...changed))),
    target: { id: "app", kind: "workspace", relativeRoot: "app" },
  });
  return targetObservations.map(
    ({ rule, location }) => `${location?.file} ${rule}`,
  );
}

const USES_WIDTH =
  'import { width } from "./shared/index";\nexport const w: number = width;\n';

describe("folders committed as links", () => {
  it("finds the modules and global types in them", async () => {
    await value.staged.write(MAIN, `${USES_WIDTH}export const d = DEPTH;\n`);
    expect(await checkApp(MAIN)).toEqual([]);
  });

  it("finds packages and built-in modules from them", async () => {
    await value.live.writeJson("node_modules/dep/package.json", {
      name: "dep",
      types: "index.d.ts",
    });
    await value.live.write(
      "node_modules/dep/index.d.ts",
      "export declare const size: number;\n",
    );
    for (const fixture of [value.baseline, value.staged])
      await fixture.write(
        SHARED,
        'import "node:path";\nexport { size as width } from "dep";\n',
      );
    await value.staged.write(MAIN, USES_WIDTH);
    const withoutNodeTypes = (found: string) => !found.startsWith(SHARED);
    const found = await checkApp(MAIN);
    expect(found.filter(withoutNodeTypes)).toEqual([]);
  });

  it("says when a package that they import is not installed", async () => {
    for (const fixture of [value.baseline, value.staged, value.live]) {
      await fixture.writeJson("app/package.json", {
        name: "app",
        dependencies: { dep: "1.0.0" },
      });
      await fixture.write(SHARED, 'export { size as width } from "dep";\n');
    }
    await value.staged.write(MAIN, USES_WIDTH);
    await expect(checkApp(MAIN)).rejects.toMatchObject({
      code: "COMPARISON_INSTALLATION_UNAVAILABLE",
    });
  });

  it("still reports what a linked folder does not have", async () => {
    await value.staged.write(MAIN, 'import "./shared/missing";\n');
    expect(await checkApp(MAIN)).toEqual([`${MAIN} typescript/TS2882`]);
  });

  it("finds code that a change in the linked folder breaks", async () => {
    for (const fixture of [value.baseline, value.staged])
      await fixture.write(MAIN, USES_WIDTH);
    const width = "shared/width.ts";
    await value.staged.write(width, 'export const width = "1";\n');
    expect(await checkApp(width)).toEqual([`${MAIN} typescript/TS2322`]);
  });

  it("reports a linked file's own problem only in the project that owns it", async () => {
    await value.staged.write(SHARED, "export const width: number = '';\n");
    expect(await checkApp(SHARED)).toEqual([]);
    for (const fixture of [value.baseline, value.staged, value.live])
      await fixture.writeJson("tsconfig.json", {
        compilerOptions: { types: [] },
        include: ["shared"],
      });
    const { targetObservations } = await typescriptAdapter.collect(
      await context(value, changes(SHARED)),
    );
    expect(
      targetObservations.map(({ rule, location }) => [location?.file, rule]),
    ).toEqual([[SHARED, "typescript/TS2322"]]);
  });
});
