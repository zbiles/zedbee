import { expect, it } from "vitest";
import {
  addSourceMentions,
  noMentions,
  type SourceMentions,
} from "../../../../../src/core/checks/compiler/reach/mentions.js";

function mentionsIn(text: string, path = "app/src/main.ts"): SourceMentions {
  const mentions = noMentions();
  addSourceMentions(mentions, path, text);
  return mentions;
}

it.each([
  'import { a } from "pkg/a";',
  "import a from 'pkg/a';",
  'export * from "pkg/a";',
  'const a = require("pkg/a");',
  "const a = import(`pkg/a`);",
  'type A = import("pkg/a").A;',
  'import a = require("pkg/a");',
  '/** @type {import("pkg/a").A} */',
  '/// <reference types="pkg/a" />',
  'declare module "pkg/a" {}',
  'import { "odd name" as b } from "pkg/a";',
  "const text = `it's`; import('pkg/a');",
])("finds the package named by %s", (text) => {
  expect(mentionsIn(text).specifiers).toContain("pkg/a");
});

it("resolves relative imports from the file's own folder", () => {
  const { paths, specifiers } = mentionsIn(
    'import "./near"; import "../../web/far";',
  );
  expect([...paths]).toEqual(
    expect.arrayContaining(["app/src/near", "web/far"]),
  );
  expect(specifiers).not.toContain("./near");
});

it("ignores a path that leaves the repository", () => {
  expect(mentionsIn('import "../../../outside"').paths).toEqual(new Set());
});

it("adds the runtime that a file's JSX comment asks for", () => {
  expect(mentionsIn("/** @jsxImportSource custom */").specifiers).toContain(
    "custom/jsx-runtime",
  );
});
