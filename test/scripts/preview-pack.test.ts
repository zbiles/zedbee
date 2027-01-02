import { expect, it } from "vitest";
import { previewVersion } from "../../scripts/packaging/preview-package.mjs";

it("stamps an exact full Git commit into a beta preview version", () => {
  expect(
    previewVersion("0.1.0-beta.24", "434b96f5b44721db356a4cbb31af1a7cfbd461b4"),
  ).toBe("0.1.0-beta.24.preview.g434b96f5b44721db356a4cbb31af1a7cfbd461b4");
  for (const [version, revision] of [
    ["0.1.0", "a".repeat(40)],
    ["0.1.0-beta.24", "abc"],
    ["0.1.0-beta.24", "A".repeat(40)],
  ]) {
    expect(() => previewVersion(version!, revision!)).toThrow();
  }
});
