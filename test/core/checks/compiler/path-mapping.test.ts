import { expect, it } from "vitest";
import { installedAliases } from "../../../../src/core/checks/compiler/path-mapping.js";

it("names the installed packages that aliases lead to", () => {
  expect(
    installedAliases({
      react: ["./node_modules/preact/compat"],
      "~ui/*": ["../../node_modules/@org/ui/src/*"],
      "@/*": ["./src/*"],
      // Names every package, so it is no use of any one of them.
      "*": ["./node_modules/*", "./types/*"],
    }),
  ).toEqual({
    patterns: ["react", "~ui/*", "*"],
    packages: ["preact", "@org/ui"],
  });
});
