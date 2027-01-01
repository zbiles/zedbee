import { beforeEach, describe, expect, it } from "vitest";
import { typescriptAdapter } from "../../../../src/features/types/domain/adapter.js";
import { changes, context, fixtures } from "./adapter-fixture.js";

const MAIN = "packages/app/src/main.ts";
const SHARED = "types/version.d.ts";
const USES_VERSION = "export const version: string = VERSION;\n";

let value: Awaited<ReturnType<typeof fixtures>>;

beforeEach(async () => {
  value = await fixtures();
  for (const fixture of [value.baseline, value.staged]) {
    await fixture.writeJson("package.json", { workspaces: ["packages/*"] });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.write(MAIN, "export {};\n");
    await fixture.write(SHARED, "declare const VERSION: string;\n");
  }
});

async function checkApp(config: object, changed: string) {
  for (const fixture of [value.baseline, value.staged])
    await fixture.writeJson("packages/app/tsconfig.json", {
      compilerOptions: { strict: true, types: [] },
      ...config,
    });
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

describe("project files from outside the workspace", () => {
  it.each([
    ["an included folder", { include: ["src", "../../types"] }],
    ["an included pattern", { include: ["src", "../../types/**/*.d.ts"] }],
    ["a listed file", { files: ["src/main.ts", `../../${SHARED}`] }],
  ])("loads %s", async (_way, config) => {
    await value.staged.write(MAIN, USES_VERSION);
    expect(await checkApp(config, MAIN)).toEqual([]);
  });

  it("reports what a change to one of them breaks", async () => {
    await value.baseline.write(MAIN, USES_VERSION);
    await value.staged.write(MAIN, USES_VERSION);
    await value.staged.write(SHARED, "declare const VERSION: number;\n");
    expect(await checkApp({ include: ["src", "../../types"] }, SHARED)).toEqual(
      [["typescript/TS2322", MAIN]],
    );
  });
});
