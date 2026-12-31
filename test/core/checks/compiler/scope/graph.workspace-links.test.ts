import { expect, it } from "vitest";
import { proveCompilerWorkspaceIndependence } from "../../../../../src/core/checks/compiler/scope/graph.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { changeSetOf } from "../../../../helpers/change-set.js";
import { createInspectionFixture } from "../../../project/fixture.js";

/** Whether `app`, which imports `@org/lib`, is independent of the change. */
async function appIsIndependentOf(changed: string) {
  const snapshot = await createInspectionFixture();
  const live = await createInspectionFixture();
  await snapshot.writeJson("package.json", {
    workspaces: ["app", "lib"],
  });
  for (const name of ["app", "lib"]) {
    await snapshot.writeJson(`${name}/package.json`, {
      name: `@org/${name}`,
      types: "src/index.ts",
    });
    await snapshot.writeJson(`${name}/tsconfig.json`, {
      compilerOptions: {
        types: [],
        module: "ESNext",
        moduleResolution: "Bundler",
      },
      include: ["src"],
    });
    await snapshot.write(
      `${name}/src/index.ts`,
      name === "app"
        ? 'export { value } from "@org/lib";\n'
        : "export const value = 1;\n",
    );
  }
  await live.write("lib/src/index.ts", "export const value = 1;\n");
  await live.symlink("../../lib", "node_modules/@org/lib");
  const inspection = await inspectRepository(snapshot.root);
  return proveCompilerWorkspaceIndependence(
    {
      repositoryRoot: live.root,
      baselineInspection: inspection,
      targetInspection: inspection,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: changeSetOf([
        { path: changed, status: "modified", addedRanges: [] },
      ]),
    },
    inspection.workspaces.find(({ relativeRoot }) => relativeRoot === "app")!,
  );
}

it("keeps a workspace that imports the changed one by name", async () => {
  expect(await appIsIndependentOf("lib/src/index.ts")).toMatchObject({
    independent: false,
  });
});
