import { expect, it } from "vitest";
import { join } from "node:path";
import { createInspectionFixture } from "../../project/fixture.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { snapshotEntryPoints } from "../../../../src/core/checks/project/entry-configuration.js";
import { captureAnalysisSources } from "../../../../src/features/check-engine/data/runner/capture-sources.js";
import { withAnalysisSourceCapture } from "../../../../src/core/project/source-capture.js";

it("reads arbitrary selected policy paths from immutable captured bytes", async () => {
  const f = await createInspectionFixture();
  await f.writeJson("package.json", { name: "app" });
  await f.write("src/start.ts", "console.log(1);");
  const path = "policies/arbitrary.config.jsonc";
  const data = {
    schemaVersion: 2 as const,
    checks: { deadCode: { entryPoints: ["src/start.ts"] } },
  };
  await f.writeJson(path, data);
  const inspection = await inspectRepository(f.root);
  const config = resolveConfig(data, join(f.root, path));
  const capture = await captureAnalysisSources([
    { snapshotRoot: inspection.snapshotRoot, paths: [path] },
  ]);
  expect(capture).toBeDefined();
  try {
    await f.writeJson(path, {
      schemaVersion: 2,
      checks: { deadCode: { entryPoints: [] } },
    });
    await withAnalysisSourceCapture(capture!, async () => {
      expect(
        await snapshotEntryPoints({
          inspection,
          config,
          repositoryRoot: f.root,
          baseline: true,
        }),
      ).toEqual(["src/start.ts"]);
    });
  } finally {
    await capture?.close();
  }
});
