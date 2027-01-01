import { ESLint } from "eslint";
import { expect, it } from "vitest";
import { managedConfig } from "../../../src/features/managed-eslint/index.js";

const eslint = new ESLint({
  overrideConfigFile: true,
  overrideConfig: [...managedConfig({ mode: "lint", managedIgnores: [] })],
});

async function problems(source: string, filePath = "app.js") {
  const [result] = await eslint.lintText(source, { filePath });
  return result!.messages.map(({ message }) => message);
}

it.each([
  ["app.js", 'console.log(process.env.X, new URL("http://x"));\nfetch("x");\n'],
  ["app.jsx", "export const a = () => window.alert(document.title);\n"],
  ["app.cjs", 'const x = require("x");\nmodule.exports = { x, __dirname };\n'],
  ["app.cjs", "exports = module.exports = {};\n"],
  ["worker.js", "onmessage = () => postMessage(1);\n"],
  ["a.test.js", 'describe("a", () => { it("b", () => { expect(vi); }); });\n'],
  ["app.js", "/* global process, $ */\n$(process);\n"],
  ["app.js", "export function fetch() {}\nexport const status = 1;\n"],
])("accepts names the environment provides: %s %j", async (file, source) => {
  expect(await problems(source, file)).toEqual([]);
});

it("still reports a mistyped or undeclared name", async () => {
  expect(await problems("cosnole.log(name);\n")).toEqual([
    "'cosnole' is not defined.",
    "'name' is not defined.",
  ]);
});

it("still reports a name that is declared twice", async () => {
  expect(await problems("var a = 1;\nvar a = 2;\nexport { a };\n")).toEqual([
    "'a' is already defined.",
  ]);
});
