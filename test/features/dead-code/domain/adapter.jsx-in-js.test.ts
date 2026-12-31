import { describe, expect, it } from "vitest";
import { deadCodeAdapter } from "../../../../src/features/dead-code/domain/adapter.js";
import { context } from "./adapter-fixture.js";

const TSCONFIG = {
  compilerOptions: {
    allowJs: true,
    jsx: "preserve",
    module: "ESNext",
    moduleResolution: "Bundler",
    paths: { "@/*": ["./src/*"] },
  },
  include: ["src"],
};

/** Unused files reported when `app.js` holds `body` and `page.js` exists. */
async function unusedFiles(body: string): Promise<readonly unknown[]> {
  const result = await deadCodeAdapter.collect(
    await context(
      "export const used = 1;\n",
      "export { App as used } from './app.js';\n",
      {},
      async (fixture) => {
        await fixture.writeJson("tsconfig.json", TSCONFIG);
        await fixture.write("src/app.js", body);
        await fixture.write("src/page.js", "export default 1;\n");
      },
    ),
  );
  return result.targetObservations
    .filter(({ rule }) => rule === "files")
    .map(({ location }) => location?.file);
}

describe("unused files when .js files hold JSX", () => {
  it.each([
    ["an element", "<div>{() => import('./page.js')}</div>"],
    ["a fragment", "<>{() => import('./page.js')}</>"],
    ["an element, through an alias", "<div>{() => import('@/page')}</div>"],
    ["a fragment, through an alias", "<>{() => import('@/page')}</>"],
  ])("counts an import inside %s", async (_, jsx) => {
    expect(await unusedFiles(`export const App = () => ${jsx};\n`)).toEqual([]);
  });

  it("counts an import elsewhere in the same file", async () => {
    expect(
      await unusedFiles(
        "export const App = () => <div />;\nimport('./page.js');\n",
      ),
    ).toEqual([]);
  });

  it("still reports a file nothing imports", async () => {
    expect(
      await unusedFiles("export const App = () => <div>page</div>;\n"),
    ).toEqual(["src/page.js"]);
  });
});
