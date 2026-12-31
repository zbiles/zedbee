import { describe, expect, it } from "vitest";
import { sourceModuleSpecifiers } from "../../../../src/core/checks/compiler/module-specifiers.js";

describe("the imports found in a source file", () => {
  it.each(["app.js", "app.jsx", "app.tsx", "APP.JS"])(
    "include those inside a React fragment in %s",
    (path) => {
      expect(
        sourceModuleSpecifiers(
          path,
          [
            'import { lazy } from "react";',
            "export const App = () => (",
            "  <>",
            '    <Route page={lazy(() => import("@/page"))} />',
            '    <img src={require("./logo.png")} />',
            "  </>",
            ");",
          ].join("\n"),
        ),
      ).toEqual(["react", "@/page", "./logo.png"]);
    },
  );

  it.each(["value.ts", "value.mts", "value.cts"])(
    "include those after an angle-bracket cast in %s",
    (path) => {
      expect(
        sourceModuleSpecifiers(
          path,
          'const value = <string>input;\nexport const next = import("./next");',
        ),
      ).toEqual(["./next"]);
    },
  );
});
