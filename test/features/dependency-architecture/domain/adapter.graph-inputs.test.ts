import { expect, it } from "vitest";
import { dependencyArchitectureAdapter } from "../../../../src/features/dependency-architecture/domain/adapter.js";
import { DEPENDENCY_RULE_NAMES } from "../../../../src/features/dependency-architecture/domain/rules.js";
import { edgeContext, stagedFindings } from "./adapter-fixture.js";

const { circular, productionToDev, unresolved } = DEPENDENCY_RULE_NAMES;

const usesVite = "import 'vite'; export const changed = 1;\n";
const vite = { devDependencies: { vite: "8.0.0" } };

it.each([
  ["vite.config.ts", []],
  ["test/setup.ts", []],
  ["src/server.ts", [productionToDev]],
])("lets only tools and tests use them: %s", async (path, expected) => {
  const context = await edgeContext(
    usesVite,
    () => Promise.resolve(),
    vite,
    path,
  );
  expect((await stagedFindings(context)).map(({ rule }) => rule)).toEqual(
    expected,
  );
});

it("knows a tool's configuration file inside a workspace", async () => {
  const path = "packages/app/vite.config.ts";
  const context = await edgeContext(
    usesVite,
    async (fixture) => {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
      });
      await fixture.writeJson("packages/app/package.json", {
        name: "app",
        private: true,
        ...vite,
      });
    },
    vite,
    path,
  );
  const findings = await stagedFindings({
    ...context,
    target: {
      id: "packages/app",
      kind: "workspace",
      relativeRoot: "packages/app",
    },
  });
  expect(findings).toEqual([]);
});

/** A cycle between a changed file and one file of another workspace. */
async function cycleThrough(manifest: object, files: readonly string[]) {
  const context = await edgeContext(
    "import { part } from 'part'; export const changed = part;\n",
    async (fixture) => {
      await fixture.writeJson("package.json", {
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
        dependencies: { part: "*" },
      });
      await fixture.writeJson("packages/part/package.json", {
        name: "part",
        private: true,
        ...manifest,
      });
      for (const file of files)
        await fixture.write(
          `packages/part/${file}`,
          `import '${"../".repeat(file.split("/").length + 1)}src/changed.js'; export const part = 1;\n`,
        );
    },
  );
  const { targetObservations } =
    await dependencyArchitectureAdapter.collect(context);
  return targetObservations.map(({ rule, identity }) => [rule, identity]);
}

it.each([
  // Bundlers read `module` before `main`.
  [{ main: "./old.js", module: "./new.js" }, ["old.ts", "new.ts"], "new.ts"],
  [{ types: "./api.d.ts" }, ["api.ts", "other.ts"], "api.ts"],
  [{}, ["main.ts", "index.ts"], "index.ts"],
  [{}, ["only.ts"], "only.ts"],
  [{}, ["src/main.ts", "src/other.ts"], "src/main.ts"],
  // `exports` closes every other way in.
  [{ main: "./old.js", exports: "./new.js" }, ["old.ts", "new.ts"], "new.ts"],
])(
  "enters a workspace package where %j says",
  async (manifest, files, entry) => {
    expect(await cycleThrough(manifest, files)).toEqual([
      [circular, `cycle:packages/part/${entry}>src/changed.ts`],
    ]);
  },
);

it("does not enter a package whose exports offer no entry", async () => {
  expect(
    await cycleThrough({ main: "./index.js", exports: { "./x": "./x.js" } }, [
      "index.ts",
    ]),
  ).toEqual([[unresolved, `edge:${unresolved}:src/changed.ts->part`]]);
});

it("says which configuration holds a broken path", async () => {
  const context = await edgeContext(
    "import { gone } from '@app/gone'; export const changed = gone;\n",
    (fixture) =>
      fixture.writeJson("tsconfig.json", {
        compilerOptions: { paths: { "@app/*": ["./src/*"] } },
        include: ["src"],
      }),
  );
  expect((await stagedFindings(context)).map(({ message }) => message)).toEqual(
    [expect.stringContaining("TypeScript configuration: tsconfig.json.")],
  );
});
