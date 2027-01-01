import { describe, expect, it } from "vitest";
import { dependencyArchitectureAdapter } from "../../../../src/features/dependency-architecture/domain/adapter.js";
import { createInspectionFixture } from "../../../core/project/fixture.js";
import { edgeContext, stagedFindings } from "./adapter-fixture.js";

const importing = (specifier: string) =>
  edgeContext(
    `import value from ${JSON.stringify(specifier)};\nexport const changed = value;\n`,
    async () => undefined,
  );

describe("dependency structure with imports that name no file", () => {
  it.each(["/vite.svg", "virtual:pwa-register", "cloudflare:workers"])(
    "leaves %s out of the graph",
    async (specifier) => {
      expect(await stagedFindings(await importing(specifier))).toEqual([]);
    },
  );

  it("does not follow an absolute path to a real file", async () => {
    const outside = await createInspectionFixture();
    await outside.write("secret.js", "import './missing.js';\n");
    const context = await importing(`${outside.root}/secret.js`);
    const outcome = await stagedFindings(context).then(
      (findings) => findings.map(({ rule }) => rule),
      () => "refused",
    );
    expect(["refused", []]).toContainEqual(outcome);
  });

  it("still reports a relative import that is missing", async () => {
    const findings = await stagedFindings(await importing("./gone"));
    expect(findings.map(({ rule }) => rule)).toEqual(["no-unresolved"]);
  });

  it.each(["../../outside.js", "https://example.invalid/outside.js"])(
    "still refuses %s",
    async (specifier) => {
      await expect(
        dependencyArchitectureAdapter.collect(await importing(specifier)),
      ).rejects.toThrow("This file has an import that leaves the repository");
    },
  );
});
