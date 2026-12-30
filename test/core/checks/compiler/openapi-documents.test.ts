import { chmod, symlink } from "node:fs/promises";
import { join } from "node:path";
import { classifyCompilerChanges } from "../../../../src/core/checks/compiler/change-inputs.js";
import { compilerInputRelevance } from "../../../../src/core/checks/compiler/inputs.js";
import { expect, it } from "vitest";
import { inspectManagedCheck } from "../../../../src/core/checks/applicability/inspect-check.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createInspectionFixture } from "../../project/fixture.js";
import type { ChangedFile } from "../../../../src/core/git/change-set.js";
import { fixtureContext } from "./compiler-context-fixture.js";

it.each(["yaml", "yml"])(
  "treats a modified regular OpenAPI %s document as ordinary",
  async (extension) => {
    const path = `docs/openapi.${extension}`;
    const docs = await fixtureContext(path, undefined, "openapi: 3.1.0\n");
    for (const check of ["types", "lint"] as const)
      expect(await inspectManagedCheck(check, docs)).toMatchObject({
        applies: false,
      });
    expect((await classifyCompilerChanges(docs)).unclassifiedPaths.size).toBe(
      0,
    );

    const source = "src/index.ts";
    const files = new Map(docs.changeSet.files);
    files.set(source, { path: source, status: "modified", addedRanges: [] });
    const mixed = { ...docs, changeSet: { ...docs.changeSet, files } };
    expect(await inspectManagedCheck("types", mixed)).toMatchObject({
      applies: true,
    });
    const classification = await classifyCompilerChanges(mixed);
    expect([...classification.sourcePaths]).toEqual([source]);
    expect(classification.unclassifiedPaths.size).toBe(0);
  },
);

it.each([
  "added",
  "deleted",
  "mode",
  "symlink",
  "aliased",
  "configuration",
] as const)("keeps OpenAPI edits relevant for a %s input", async (kind) => {
  if (
    process.platform === "win32" &&
    ["mode", "symlink", "aliased"].includes(kind)
  )
    return;
  const path = "docs/openapi.yaml";
  const context = await fixtureContext(path);
  const [base, target] = await Promise.all([
    createInspectionFixture(),
    createInspectionFixture(),
  ]);
  for (const snapshot of [base, target]) {
    await snapshot.writeJson("package.json", { name: "fixture" });
    await snapshot.write("src/index.ts", "export const value = 1;\n");
    await snapshot.writeJson("tsconfig.json", {
      include: ["src"],
      ...(kind === "configuration" ? { extends: "./docs/openapi.yaml" } : {}),
    });
    await snapshot.write("docs/other.yaml", "openapi: 3.1.0\n");
  }
  if (kind !== "added") await base.write(path, "{}\n");
  if (kind === "symlink") {
    await symlink("other.yaml", join(target.root, path));
  } else if (kind !== "deleted") {
    await target.write(path, '{ "compilerOptions": { "strict": true } }\n');
  }
  if (kind === "mode") await chmod(join(target.root, path), 0o755);
  if (kind === "aliased") {
    for (const snapshot of [base, target])
      await symlink(
        "../docs/openapi.yaml",
        join(snapshot.root, "src/input.ts"),
      );
  }
  const baselineInspection = await inspectRepository(base.root);
  const targetInspection = await inspectRepository(target.root);
  const changed = {
    ...context,
    baselineInspection,
    targetInspection,
    changeSet: {
      ...context.changeSet,
      files: new Map<string, ChangedFile>([
        [
          path,
          {
            path,
            status: kind === "added" || kind === "deleted" ? kind : "modified",
            addedRanges: [],
          },
        ],
      ]),
    },
  };
  expect(
    await compilerInputRelevance(changed, targetInspection.workspaces[0]!),
  ).toMatchObject({
    relevant: true,
    reason: kind === "configuration" ? "configuration" : "unknown",
  });
  const classification = await classifyCompilerChanges(changed);
  if (kind === "configuration") {
    expect(classification.requiresBroadComparison).toBe(true);
  } else {
    expect(classification.unclassifiedPaths.has(path)).toBe(true);
  }
});
