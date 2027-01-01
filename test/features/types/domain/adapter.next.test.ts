import { describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import type { InspectionFixture } from "../../../core/project/fixture.js";
import { changes, context, fixtures, target } from "./adapter-fixture.js";

const PAGE = `import logo from "./logo.svg";
export const width: number = logo.width;
`;

async function writeApp(
  fixture: InspectionFixture,
  folder: string,
  dependencies: Readonly<Record<string, string>>,
  include: readonly string[] = ["next-env.d.ts", "**/*.ts"],
): Promise<void> {
  await fixture.writeJson(`${folder}package.json`, {
    name: "app",
    private: true,
    dependencies,
  });
  await fixture.writeJson(`${folder}tsconfig.json`, {
    compilerOptions: { strict: true, types: [] },
    include,
  });
  await fixture.write(`${folder}src/page.ts`, "export {};\n");
}

async function installNext(fixture: InspectionFixture): Promise<void> {
  await fixture.writeJson("node_modules/next/package.json", {
    name: "next",
    version: "16.0.0",
    types: "index.d.ts",
  });
  await fixture.write("node_modules/next/index.d.ts", "export {};\n");
  await fixture.write(
    "node_modules/next/image-types/global.d.ts",
    'declare module "*.svg" { const image: { width: number }; export default image; }\n',
  );
}

async function problems(
  folder: string,
  prepare: (fixture: InspectionFixture) => Promise<void>,
): Promise<readonly string[]> {
  const value = await fixtures();
  await installNext(value.live);
  for (const fixture of [value.baseline, value.staged, value.live])
    await prepare(fixture);
  await value.staged.write(`${folder}src/page.ts`, PAGE);
  const relativeRoot = folder === "" ? "." : folder.slice(0, -1);
  const { targetObservations } = await typescriptAdapter.collect({
    ...(await context(value, changes(`${folder}src/page.ts`, 1, 2))),
    target: { ...target, id: relativeRoot, relativeRoot },
  });
  return targetObservations.map(({ rule }) => rule);
}

describe("a Next.js project whose next-env.d.ts Git ignores", () => {
  it("knows the types of imported images", async () => {
    await expect(
      problems("", (fixture) => writeApp(fixture, "", { next: "16.0.0" })),
    ).resolves.toEqual([]);
  });

  it("knows them in one app of a monorepo", async () => {
    await expect(
      problems("apps/web/", async (fixture) => {
        await fixture.writeJson("package.json", {
          private: true,
          workspaces: ["apps/*"],
        });
        await writeApp(fixture, "apps/web/", { next: "16.0.0" });
      }),
    ).resolves.toEqual([]);
  });

  it("uses the committed file when there is one", async () => {
    await expect(
      problems("", async (fixture) => {
        await writeApp(fixture, "", { next: "16.0.0" });
        await fixture.write("next-env.d.ts", "export {};\n");
      }),
    ).resolves.toEqual(["typescript/TS2307"]);
  });

  it("leaves the file out when the project does", async () => {
    await expect(
      problems("", (fixture) =>
        writeApp(fixture, "", { next: "16.0.0" }, ["src"]),
      ),
    ).resolves.toEqual(["typescript/TS2307"]);
  });

  it("does not add it to other projects", async () => {
    await expect(
      problems("", (fixture) => writeApp(fixture, "", {})),
    ).resolves.toEqual(["typescript/TS2307"]);
  });
});
