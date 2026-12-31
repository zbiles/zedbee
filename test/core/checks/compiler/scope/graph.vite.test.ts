import { expect, it } from "vitest";
import { proveCompilerWorkspaceIndependence } from "../../../../../src/core/checks/compiler/scope/graph.js";
import type { InspectionContext } from "../../../../../src/core/checks/contract/adapter.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import { inspectRepository } from "../../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../../project/fixture.js";

/** Installed packages exist only in the project, never in its snapshot. */
async function viteWorkspace(clientTypes: string) {
  const f = await createInspectionFixture();
  const live = await createInspectionFixture();
  await f.writeJson("package.json", { workspaces: ["web", "extension"] });
  for (const name of ["web", "extension"]) {
    await f.writeJson(`${name}/package.json`, { name });
    await f.writeJson(`${name}/tsconfig.json`, {
      compilerOptions: {
        types: [],
        module: "ESNext",
        moduleResolution: "Bundler",
      },
      include: ["src"],
    });
    for (const fixture of [f, live])
      await fixture.write(
        `${name}/src/main.ts`,
        "export const mode = import.meta.env;\n",
      );
  }
  await live.writeJson("extension/node_modules/vite/package.json", {
    name: "vite",
    exports: { "./client": { types: "./client.d.ts" } },
  });
  await live.write("extension/node_modules/vite/client.d.ts", clientTypes);
  await f.write(
    "extension/src/vite-env.d.ts",
    '/// <reference types="vite/client" />\n',
  );
  const inspection = await inspectRepository(f.root);
  return {
    context: {
      repositoryRoot: live.root,
      baselineInspection: inspection,
      targetInspection: inspection,
      config: resolveConfig({ schemaVersion: 2 }),
      changeSet: {
        isEmpty: false,
        files: new Map([
          [
            "web/src/main.ts",
            { path: "web/src/main.ts", status: "modified", addedRanges: [] },
          ],
        ]),
        containsAddedLine: () => false,
      },
    } satisfies InspectionContext,
    workspace: inspection.workspaces.find(
      ({ relativeRoot }) => relativeRoot === "extension",
    )!,
  };
}

it("leaves an unaffected Vite workspace out of the check", async () => {
  const { context, workspace } = await viteWorkspace(
    "interface ImportMeta { readonly env: Record<string, string>; }",
  );
  expect(await proveCompilerWorkspaceIndependence(context, workspace)).toEqual({
    independent: true,
    reason: "disjoint-inputs",
  });
});

it.each([
  ["cannot be found", '/// <reference types="not-installed" />'],
  ["load a changed workspace", 'import "../../../web/src/main";'],
])("keeps a workspace whose referenced types %s", async (_name, types) => {
  const { context, workspace } = await viteWorkspace(types);
  expect(
    await proveCompilerWorkspaceIndependence(context, workspace),
  ).toMatchObject({ independent: false, reason: "unknown" });
});
