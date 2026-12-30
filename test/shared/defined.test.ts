import { expect, it } from "vitest";
import { defined } from "../../src/shared/defined.js";

it("leaves out only the fields that are undefined", () => {
  expect(
    Object.keys(defined({ a: undefined, b: null, c: false, d: 0, e: "" })),
  ).toEqual(["b", "c", "d", "e"]);
});
