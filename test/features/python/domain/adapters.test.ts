import { expect, it } from "vitest";
import { createPythonAdapters } from "../../../../src/features/python/domain/adapters.js";

it("registers each supported Python check with a distinct shared-dispatch target", async () => {
  const adapters = createPythonAdapters(async () => {
    throw new Error("not run");
  });
  expect(adapters.map((a) => a.id)).toEqual([
    "lint",
    "structuralSecurity",
    "cyclomaticComplexity",
    "readabilityComplexity",
    "formatting",
  ]);
  const changeSet = {
    isEmpty: false,
    files: new Map([
      ["app.py", { path: "app.py", status: "modified", addedRanges: [] }],
    ]),
  };
  const inspection = await adapters[0]!.inspect({ changeSet } as never);
  expect(inspection).toMatchObject({
    applies: true,
    targets: [
      { id: "Python (managed)", kind: "repository", relativeRoot: "." },
    ],
  });
});
