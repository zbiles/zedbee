import { resolveConfig } from "../../../src/configuration/profiles.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import type { ChangedFile } from "../../../src/git/change-set.js";

export async function fixtureContext(
  path: string,
  previousPath?: string,
  contents?: string,
) {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "synthetic" });
  await fixture.writeJson("tsconfig.json", { include: ["src"] });
  await fixture.write("src/index.ts", "export const value = 1;\n");
  if (contents !== undefined) await fixture.write(path, contents);
  const inspection = await inspectRepository(fixture.root);
  const file = {
    path,
    status: previousPath === undefined ? "modified" : "renamed",
    addedRanges: [],
    ...(previousPath === undefined ? {} : { previousPath }),
  } as ChangedFile;
  return {
    repositoryRoot: fixture.root,
    baselineInspection: inspection,
    targetInspection: inspection,
    config: resolveConfig({ schemaVersion: 2, profile: "recommended" }),
    changeSet: {
      files: new Map([[path, file]]),
      isEmpty: false,
      containsAddedLine: () => false,
    },
  };
}
