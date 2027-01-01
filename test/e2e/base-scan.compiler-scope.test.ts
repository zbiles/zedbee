import { describe, expect, it } from "vitest";
import { runScan } from "../../src/features/scan/domain/run-scan.js";

describe("committed range compiler scope with JSON data", () => {
  it("skips independent missing installations for mixed source and data changes", async () => {
    const { createSeparateCompilerWorkspaces } =
      await import("../helpers/separate-compiler-workspaces.js");
    const repo = await createSeparateCompilerWorkspaces({
      "docs/data.json": '{"value":1}\n',
      "extension/src/local.json": '{"value":true}\n',
      "extension/src/style.css": "body { color: red; }\n",
      "extension/src/index.ts":
        'import "./style.css"; import data from "./local.json"; export const flag = data.value; export { value } from "fixture-package";\n',
    });
    await repo.git(["branch", "base-control"]);
    await repo.write("web/src/index.ts", "export const value = 2;\n");
    await repo.write("docs/data.json", '{"value":2}\n');
    await repo.write("api/value.py", "value = 2\n");
    await repo.commitAll("source and documentation data");
    const report = await runScan({
      repositoryRoot: repo.root,
      baseRef: "base-control",
    });
    expect(report.outcome).toBe("pass");
    for (const checkId of ["lint", "types"]) {
      expect(report.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            checkId,
            target: "web",
            status: "completed",
          }),
          expect.objectContaining({
            checkId,
            target: "e2e",
            status: "skipped",
          }),
          expect.objectContaining({
            checkId,
            target: "extension",
            status: "skipped",
          }),
        ]),
      );
    }
  });

  it.each(["relative", "alias"])(
    "retains a sibling importing the changed JSON through a %s",
    async (kind) => {
      const { createSeparateCompilerWorkspaces } =
        await import("../helpers/separate-compiler-workspaces.js");
      const repo = await createSeparateCompilerWorkspaces({
        "docs/data.json": '{"value":"before"}\n',
        "extension/src/index.ts": `import data from "${kind === "alias" ? "@data" : "../../docs/data.json"}"; export const value: string = data.value;\n`,
        ...(kind === "alias"
          ? {
              "extension/tsconfig.json": JSON.stringify({
                compilerOptions: {
                  module: "ESNext",
                  moduleResolution: "Bundler",
                  resolveJsonModule: true,
                  types: [],
                  strict: true,
                  paths: { "@data": ["../docs/data.json"] },
                },
                include: ["src"],
              }),
            }
          : {}),
      });
      await repo.git(["branch", "base-control"]);
      await repo.write("docs/data.json", '{"value":2}\n');
      await repo.commitAll("change imported documentation data");
      const report = await runScan({
        repositoryRoot: repo.root,
        baseRef: "base-control",
      });
      expect(report.outcome).toBe("blocked");
      expect(report.checks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            checkId: "types",
            target: "extension",
            status: "completed",
            findings: expect.arrayContaining([
              expect.objectContaining({ rule: "typescript/TS2322" }),
            ]),
          }),
          expect.objectContaining({
            checkId: "types",
            target: "e2e",
            status: "skipped",
          }),
        ]),
      );
    },
  );
  it("skips projects that do not import changed or renamed JSON", async () => {
    const { createSeparateCompilerWorkspaces } =
      await import("../helpers/separate-compiler-workspaces.js");
    const repo = await createSeparateCompilerWorkspaces({
      "docs/data.json": '{"value":1}\n',
    });
    await repo.git(["branch", "base-control"]);
    await repo.write("docs/data.json", '{"value":2}\n');
    await repo.git(["add", "docs/data.json"]);
    const indexReport = await runScan({ repositoryRoot: repo.root });
    expect(indexReport.outcome).toBe("pass");
    // Neither project imports the data, so its missing package is irrelevant.
    for (const checkId of ["lint", "types"])
      for (const target of ["extension", "e2e"])
        expect(indexReport.checks).toContainEqual(
          expect.objectContaining({ checkId, target, status: "skipped" }),
        );
    await repo.git(["mv", "docs/data.json", "docs/renamed.json"]);
    await repo.commitAll("rename documentation data");
    const baseReport = await runScan({
      repositoryRoot: repo.root,
      baseRef: "base-control",
    });
    expect(baseReport.outcome).toBe("pass");
    expect(baseReport.checks.map(({ status }) => status)).not.toContain(
      "incomplete",
    );
    for (const target of ["extension", "e2e"])
      expect(baseReport.checks).toContainEqual(
        expect.objectContaining({
          checkId: "types",
          target,
          status: "skipped",
        }),
      );
  });

  it("keeps the check incomplete when changed JSON and an unavailable package are both consumed", async () => {
    const { createSeparateCompilerWorkspaces } =
      await import("../helpers/separate-compiler-workspaces.js");
    const repo = await createSeparateCompilerWorkspaces({
      "docs/data.json": '{"value":"before"}\n',
      "extension/src/index.ts":
        'import data from "../../docs/data.json"; export const value: string = data.value; export { value as other } from "fixture-package";\n',
    });
    await repo.git(["branch", "base-control"]);
    await repo.write("docs/data.json", '{"value":"after"}\n');
    await repo.commitAll("change imported data");
    const report = await runScan({
      repositoryRoot: repo.root,
      baseRef: "base-control",
    });
    expect(report.outcome).toBe("incomplete");
    expect(report.checks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          checkId: "types",
          target: "extension",
          status: "incomplete",
          error: expect.objectContaining({
            code: "COMPARISON_INSTALLATION_UNAVAILABLE",
          }),
        }),
        expect.objectContaining({
          checkId: "types",
          target: "e2e",
          status: "skipped",
        }),
      ]),
    );
  });
});
