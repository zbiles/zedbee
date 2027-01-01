import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  createManagedEslint,
  type ManagedEslintMode,
} from "../../../src/features/managed-eslint/index.js";

async function reported(mode: ManagedEslintMode, source: string) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "other-rules-")));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, "app.jsx"), source);
  const [result] = await createManagedEslint({
    cwd,
    mode,
    managedIgnores: [],
    reactVersion: "19.0.0",
  }).lintFiles(["app.jsx"]);
  return result!.messages.map(({ ruleId }) => ruleId);
}

const MODES = ["lint", "react-correctness", "react-accessibility"] as const;

describe.each(MODES)("comments for the project's own ESLint: %s", (mode) => {
  it.each([
    "// eslint-disable-next-line no-magic-numbers\nexport const x = 5;\n",
    "/* eslint-disable import/order */\nexport const x = 1;\n",
    '/* eslint no-made-up: "error" */\nexport const x = 1;\n',
    "/* eslint-disable */\nexport const x = 1;\n",
  ])("reports nothing for %j", async (source) => {
    expect(await reported(mode, source)).toEqual([]);
  });

  it("still reports code that does not parse", async () => {
    expect(await reported(mode, "export const = 1;\n")).toEqual([null]);
  });
});

it("still follows comments about its own rules", async () => {
  expect(await reported("lint", "debugger;\n")).toEqual(["no-debugger"]);
  expect(
    await reported(
      "lint",
      "// eslint-disable-next-line no-debugger\ndebugger;\n",
    ),
  ).toEqual([]);
});

it("reports a rule that a comment turns on in one check only", async () => {
  const source = '/* eslint no-console: "error" */\nconsole.log(1);\n';
  expect(await reported("lint", source)).toContain("no-console");
  expect(await reported("react-correctness", source)).toEqual([]);
});
