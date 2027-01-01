import { beforeEach, describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

const MAIN = "packages/app/src/main.ts";
const LIBRARY = "packages/lib/src/index.ts";
const LIBRARY_WIDTH = "packages/lib/src/size/width.ts";
const usesWidth = (from: string) =>
  `import { width } from "${from}";\nexport const size: number = width;\n`;

let value: Awaited<ReturnType<typeof fixtures>>;

/** Two composite projects. Only the working copy has the library's build. */
beforeEach(async () => {
  value = await fixtures();
  const compilerOptions = {
    composite: true,
    strict: true,
    module: "ESNext",
    moduleResolution: "Bundler",
    types: [],
    rootDir: "src",
    outDir: "dist",
  };
  for (const fixture of [value.baseline, value.staged, value.live]) {
    await fixture.writeJson("package.json", { workspaces: ["packages/*"] });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.writeJson("packages/app/tsconfig.json", {
      compilerOptions: {
        ...compilerOptions,
        paths: { "~lib/*": ["../lib/dist/*"] },
      },
      include: ["src"],
      references: [{ path: "../lib" }],
    });
    await fixture.write(MAIN, "export {};\n");
    await fixture.writeJson("packages/lib/package.json", {
      name: "@org/lib",
      exports: {
        ".": { types: "./dist/index.d.ts" },
        "./size/*": { types: "./dist/size/*.d.ts" },
      },
    });
    await fixture.writeJson("packages/lib/tsconfig.json", {
      compilerOptions,
      include: ["src"],
    });
    await fixture.write(LIBRARY, 'export { width } from "./size/width";\n');
    await fixture.write(LIBRARY_WIDTH, "export const width: number = 1;\n");
  }
  await value.live.symlink("../../packages/lib", "node_modules/@org/lib");
  await value.live.write(
    "packages/lib/dist/index.d.ts",
    "export declare const width: string;\n",
  );
});

async function checkApp(changed: string) {
  const { targetObservations } = await typescriptAdapter.collect({
    ...(await context(value, changes(changed))),
    target: {
      id: "packages/app",
      kind: "workspace",
      relativeRoot: "packages/app",
    },
  });
  return targetObservations.map(({ rule, location }) => [rule, location?.file]);
}

describe("build output of a referenced project", () => {
  it.each([
    ["the package", "@org/lib"],
    ["a path in the package", "@org/lib/size/width"],
    ["a relative path", "../../lib/dist/index"],
    ["an alias", "~lib/size/width"],
  ])("comes from the staged source when imported by %s", async (_way, from) => {
    await value.staged.write(MAIN, usesWidth(from));
    expect(await checkApp(MAIN)).toEqual([]);
  });

  it("reports what a change to that source breaks", async () => {
    for (const fixture of [value.baseline, value.staged])
      await fixture.write(MAIN, usesWidth("@org/lib"));
    await value.staged.write(LIBRARY_WIDTH, 'export const width = "1";\n');
    expect(await checkApp(LIBRARY_WIDTH)).toEqual([
      ["typescript/TS2322", MAIN],
    ]);
  });

  it("still reports a file that no source builds", async () => {
    await value.staged.write(MAIN, usesWidth("@org/lib/size/gone"));
    expect(await checkApp(MAIN)).toEqual([["typescript/TS2307", MAIN]]);
  });

  it.each(["@org/lib", "~lib/size/width"])(
    "is still required without a reference to the project (%s)",
    async (from) => {
      await value.live.write(
        "packages/lib/dist/size/width.d.ts",
        "export declare const width: number;\n",
      );
      for (const fixture of [value.baseline, value.staged])
        await fixture.writeJson("packages/app/tsconfig.json", {
          compilerOptions: {
            module: "ESNext",
            moduleResolution: "Bundler",
            paths: { "~lib/*": ["../../node_modules/@org/lib/dist/*"] },
          },
        });
      await value.staged.write(MAIN, usesWidth(from));
      await expect(checkApp(MAIN)).rejects.toMatchObject({
        code: "COMPARISON_INPUTS_UNVERIFIED",
      });
    },
  );
});
