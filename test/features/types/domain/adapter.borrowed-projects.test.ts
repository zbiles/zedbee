import { beforeEach, describe, expect, it } from "vitest";
import { lintAdapter } from "../../../../src/features/lint/domain/lint-adapter.js";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

const SHARED = "shared/index.ts";
const WIDTH = "export const width: number = 1;\n";
const BROKEN = "export const width: number = '1';\n";

let value: Awaited<ReturnType<typeof fixtures>>;

/** The root owns `shared`, which only `app` and the looser `other` compile. */
beforeEach(async () => {
  value = await fixtures();
  await everywhere("package.json", { workspaces: ["app", "other"] });
  for (const [name, strict] of [
    ["app", true],
    ["other", false],
  ] as const) {
    await everywhere(`${name}/package.json`, { name });
    await everywhere(`${name}/tsconfig.json`, config({ strict }));
    await everywhere(
      `${name}/src/main.ts`,
      'import { width } from "../../shared/index";\nexport const w: number = width;\n',
    );
  }
  await everywhere(SHARED, WIDTH);
});

const config = (options: object, include = "src") => ({
  compilerOptions: {
    module: "ESNext",
    moduleResolution: "Bundler",
    types: [],
    ...options,
  },
  include: [include],
});

async function everywhere(path: string, content: string | object) {
  for (const fixture of [value.baseline, value.staged, value.live])
    await fixture.write(
      path,
      typeof content === "string" ? content : JSON.stringify(content),
    );
}

/** Checks the workspace at the root of the repository. */
async function checkRoot(changed = SHARED) {
  const { baselineObservations, targetObservations } =
    await typescriptAdapter.collect(await context(value, changes(changed)));
  const [before, after] = [baselineObservations, targetObservations].map(
    (found) => found.map(({ rule, location }) => `${location?.file} ${rule}`),
  );
  return { before, after };
}

const ERROR = `${SHARED} typescript/TS2322`;

describe("files that only another workspace's project covers", () => {
  it("checks them with that project, once", async () => {
    expect(await checkRoot()).toEqual({ before: [], after: [] });
    await value.staged.write(SHARED, BROKEN);
    expect(await checkRoot()).toEqual({ before: [], after: [ERROR] });
  });

  it("knows which errors were there before", async () => {
    await everywhere(SHARED, BROKEN);
    await value.staged.write(SHARED, `${BROKEN}export const more = 1;\n`);
    expect(await checkRoot()).toEqual({ before: [ERROR], after: [ERROR] });
  });

  it("finds code beside them that the change breaks", async () => {
    await everywhere("shared/size.ts", "export const size: number = 1;\n");
    await everywhere(
      SHARED,
      'import { size } from "./size";\nexport const width: number = size;\n',
    );
    await value.staged.write("shared/size.ts", "export const size = '1';\n");
    const { after } = await checkRoot("shared/size.ts");
    expect(after).toEqual([ERROR]);
  });

  it("uses them beside a root config for other files", async () => {
    await everywhere("tsconfig.json", config({ strict: true }, "scripts"));
    await everywhere("scripts/build.ts", "export const old: number = '';\n");
    await value.staged.write(SHARED, BROKEN);
    const { after } = await checkRoot();
    expect(after).toEqual([ERROR]);
  });

  it("keeps the settings of the workspace's own project", async () => {
    await everywhere("tsconfig.json", config({ strict: false }, "shared"));
    const loose = "export const width: number = null;\n";
    await value.staged.write(SHARED, loose);
    expect((await checkRoot()).after).toEqual([]);
  });

  it("does not ask for a config when none of them changed", async () => {
    await everywhere("vitest.config.ts", "export default {};\n");
    expect(await checkRoot("app/src/main.ts")).toEqual({
      before: [],
      after: [],
    });
  });

  it("still says when no project covers a changed file", async () => {
    await everywhere("vitest.config.ts", "export default {};\n");
    await expect(checkRoot("vitest.config.ts")).rejects.toMatchObject({
      code: "TYPESCRIPT_PROJECT_MISMATCH",
      paths: ["vitest.config.ts"],
    });
  });

  it("gives typed lint the same project", async () => {
    await value.staged.write(
      SHARED,
      `${WIDTH}export async function save() {}\nsave();\n`,
    );
    const { targetObservations } = await lintAdapter.collect({
      ...(await context(value, changes(SHARED))),
      policy: (await context(value)).config.checks.lint,
    });
    expect(targetObservations.map(({ rule }) => rule)).toContain(
      "@typescript-eslint/no-floating-promises",
    );
  });
});
