import { expect, it } from "vitest";
import { collectStructuralSecurityObservations } from "../../../../src/features/structural-security/domain/collect-observations.js";

const found = (file: string, source: string) =>
  collectStructuralSecurityObservations(file, source).map(
    ({ rule, location }) =>
      `${rule} ${location?.startLine}:${location?.startColumn}`,
  );

it.each([
  ["a variance marker", "a.ts", "interface Box<out T> { value: T }"],
  ["a property named abstract", "a.ts", "interface A { abstract?: boolean }"],
  [
    "a default export without a body",
    "a.d.ts",
    "export default function (): A;",
  ],
  [
    "a keyword as an export name",
    "a.js",
    "const _n = 1; export { _n as null };",
  ],
  ["a const type parameter", "a.tsx", "const f = <const T,>(x: T) => x;"],
])("inspects a file with %s", (_, file, source) => {
  expect(found(file, `${source}\n  eval("1");\n`)).toEqual(["direct-eval 2:3"]);
});

it("still finds code between types it cannot read", () => {
  const source = `interface Box<in out T> { value: T }
export class Runner<const T extends readonly string[]> {
  run(text: string): void;
  run(text: string) {
    eval(text as string);
  }
}
`;
  expect(found("a.ts", source)).toEqual(["direct-eval 5:5"]);
});

it("still rejects code that is not valid", () => {
  expect(() => found("a.ts", "interface Box<out T> {\neval(1);\n")).toThrow();
});
