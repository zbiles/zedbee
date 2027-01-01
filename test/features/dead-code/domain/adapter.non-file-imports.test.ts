import { describe, expect, it } from "vitest";
import { deadCodeAdapter } from "../../../../src/features/dead-code/domain/adapter.js";
import { context } from "./adapter-fixture.js";

const importing = (specifier: string) =>
  context(
    "export const used = 1;\n",
    `import value from ${JSON.stringify(specifier)};\nexport const used = value;\n`,
  );

describe("unused code with imports that name no file", () => {
  it.each(["/vite.svg", "virtual:pwa-register", "cloudflare:workers"])(
    "accepts %s without a finding",
    async (specifier) => {
      const result = await deadCodeAdapter.collect(await importing(specifier));
      expect(result.targetObservations).toEqual([]);
    },
  );

  it("still reports an undeclared package with the same first word", async () => {
    const result = await deadCodeAdapter.collect(await importing("cloudflare"));
    expect(result.targetObservations.map(({ rule }) => rule)).toEqual([
      "unlisted",
    ]);
  });

  it("still reports a relative import that is missing", async () => {
    const result = await deadCodeAdapter.collect(await importing("./gone"));
    expect(result.targetObservations.map(({ rule }) => rule)).toEqual([
      "unresolved",
    ]);
  });

  it.each(["../../../outside.js", "https://example.invalid/outside.js"])(
    "still refuses %s",
    async (specifier) => {
      await expect(
        deadCodeAdapter.collect(await importing(specifier)),
      ).rejects.toThrow("This file has an import that leaves the repository");
    },
  );
});
