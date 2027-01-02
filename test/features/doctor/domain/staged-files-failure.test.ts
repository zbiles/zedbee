import { expect, it } from "vitest";
import { runDiagnostics } from "../../../../src/features/doctor/domain/diagnostics.js";
import { RepositoryInspectionError } from "../../../../src/core/files/inspection-error.js";
import { SnapshotError } from "../../../../src/core/git/snapshot/path.js";

const STAGED_FILE_DIAGNOSTICS = new Set([
  "workspace-inspection",
  "project-prettier",
]);

async function failuresFor(error: Error) {
  const diagnostics = await runDiagnostics(
    (id) =>
      STAGED_FILE_DIAGNOSTICS.has(id)
        ? Promise.reject(error)
        : Promise.resolve({ id, status: "pass", message: "Ready." }),
    { cwd: "/unused", environment: {} },
  );
  return diagnostics.filter(({ status }) => status === "fail");
}

it("names the staged file it cannot read, once", async () => {
  expect(
    await failuresFor(
      new RepositoryInspectionError("INVALID_SNAPSHOT_DATA", "private detail", {
        path: "package.json",
        reason: "invalid-json",
      }),
    ),
  ).toEqual([
    {
      id: "workspace-inspection",
      status: "fail",
      message:
        "Zedbee could not inspect the staged snapshot. This file is not valid JSON. Path: package.json.",
      remediation: "Correct this file, stage it, then retry.",
    },
    {
      id: "project-prettier",
      status: "fail",
      message: "Not checked: workspace-inspection has to pass first.",
    },
  ]);
});

it("asks for a merge conflict to be resolved", async () => {
  const [first] = await failuresFor(
    new SnapshotError("UNRESOLVED_INDEX", "private detail"),
  );
  expect(first?.remediation).toBe(
    "Resolve the staged merge entries and try again.",
  );
});
