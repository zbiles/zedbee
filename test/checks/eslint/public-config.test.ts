import { describe, expect, it } from "vitest";
import { ESLint } from "eslint";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { managedConfig } from "../../../src/checks/eslint/managed-config.js";

describe("public ESLint config", () => {
  it("exports shared lint and React rules with typed project service", async () => {
    const { createSwarmEslintConfig } = await import("zedbee/eslint");
    const root = await mkdtemp(join(tmpdir(), "swarm-eslint-"));
    try {
      await writeFile(
        join(root, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: { strict: true },
          include: ["**/*"],
        }),
      );
      await writeFile(
        join(root, "file.tsx"),
        "const value: any = 1; export const x: string = value; Promise.resolve(1);\n",
      );
      const config = createSwarmEslintConfig({
        tsconfigRootDir: root,
        reactVersion: "19.0.0",
      });
      const engine = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: config,
      });
      const result = await engine.lintFiles(["file.tsx"]);
      expect(
        result[0]?.messages.some(
          (m) => m.ruleId === "@typescript-eslint/no-unsafe-assignment",
        ),
      ).toBe(true);
      expect(
        result[0]?.messages.some(
          (m) => m.ruleId === "@typescript-eslint/no-floating-promises",
        ),
      ).toBe(true);
      const actual = await engine.calculateConfigForFile("file.tsx");
      const expected = new ESLint({
        cwd: root,
        overrideConfigFile: true,
        overrideConfig: [
          ...managedConfig({
            mode: "lint",
            managedIgnores: [],
            typedProject: { programs: [] },
          }),
          ...managedConfig({
            mode: "react-correctness",
            managedIgnores: [],
            reactVersion: "19.0.0",
          }),
          ...managedConfig({ mode: "react-accessibility", managedIgnores: [] }),
        ],
      });
      expect(actual?.rules).toEqual(
        (await expected.calculateConfigForFile("file.tsx"))?.rules,
      );
      expect(await engine.isPathIgnored("nested/generated/file.ts")).toBe(true);
      expect(
        createSwarmEslintConfig({ typeInformation: "basic" }).length,
      ).toBeGreaterThan(0);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("supports basic JS and TS, patched accessibility, and repeat composition", async () => {
    const { createSwarmEslintConfig } = await import("zedbee/eslint");
    const config = createSwarmEslintConfig({
      typeInformation: "basic",
      reactVersion: "19.0.0",
    });
    const engine = new ESLint({
      overrideConfigFile: true,
      overrideConfig: config,
    });
    const js = await engine.calculateConfigForFile("example.js");
    const ts = await engine.calculateConfigForFile("example.ts");
    expect(js?.rules?.["no-undef"]?.[0]).toBe(2);
    expect(
      js?.rules?.["@typescript-eslint/no-unsafe-assignment"],
    ).toBeUndefined();
    expect(
      ts?.rules?.["@typescript-eslint/no-unsafe-assignment"],
    ).toBeUndefined();
    const valid = await engine.lintText(
      'export const x = <div role="separator" tabIndex={0} aria-valuenow={5} onKeyDown={() => {}} />;',
      { filePath: "example.jsx" },
    );
    const malformed = await engine.lintText(
      'export const x = <div role="separator" tabIndex={0} onKeyDown={() => {}} />;',
      { filePath: "example.jsx" },
    );
    expect(valid[0]?.messages.map((m) => m.ruleId)).not.toContain(
      "jsx-a11y/no-noninteractive-element-interactions",
    );
    expect(malformed[0]?.messages.map((m) => m.ruleId)).toContain(
      "jsx-a11y/no-noninteractive-element-interactions",
    );
    const hooks = await engine.lintText(
      "function Example({ ok }) { if (ok) { React.useState(0); } return null; } export default Example;",
      { filePath: "example.jsx" },
    );
    expect(hooks[0]?.messages.map((m) => m.ruleId)).toContain(
      "react-hooks/rules-of-hooks",
    );
    const repeat = new ESLint({
      overrideConfigFile: true,
      overrideConfig: [
        ...config,
        ...createSwarmEslintConfig({
          typeInformation: "basic",
          reactVersion: "19.0.0",
        }),
      ],
    });
    expect((await repeat.calculateConfigForFile("example.jsx"))?.rules).toEqual(
      (await engine.calculateConfigForFile("example.jsx"))?.rules,
    );
    expect(() =>
      createSwarmEslintConfig({ tsconfigRootDir: "relative" }),
    ).toThrow(/absolute/);
  });
  it("can select React correctness without DOM accessibility", async () => {
    const { createSwarmEslintConfig } = await import("zedbee/eslint");
    const makeEngine = (reactAccessibility: boolean) =>
      new ESLint({
        overrideConfigFile: true,
        overrideConfig: createSwarmEslintConfig({
          typeInformation: "basic",
          reactVersion: "19.0.0",
          reactAccessibility,
        }),
      });
    const withDom =
      await makeEngine(true).calculateConfigForFile("example.jsx");
    const withoutDom =
      await makeEngine(false).calculateConfigForFile("example.jsx");
    expect(withDom?.rules?.["jsx-a11y/alt-text"]?.[0]).toBe(2);
    expect(withoutDom?.rules?.["jsx-a11y/alt-text"]).toBeUndefined();
    expect(withoutDom?.rules?.["react-hooks/rules-of-hooks"]?.[0]).toBe(2);
    expect(withoutDom?.rules?.["react/jsx-key"]?.[0]).toBe(2);
  });
});
