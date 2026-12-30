import { previewPrettierSettingsImport } from "../../../src/setup/prettier/import.js";
import { GitClient } from "../../../src/git/client.js";
import { cp, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_FORMATTING_SETTINGS } from "../../../src/configuration/checks/formatting.js";
import { createInspectionFixture } from "../../project/fixture.js";

async function markerExists(root: string, name: string): Promise<boolean> {
  try {
    await lstat(join(root, name));
    return true;
  } catch {
    return false;
  }
}

describe("previewPrettierSettingsImport", () => {
  it("imports only live repository settings and ignore rules despite ignored checkout symlinks", async () => {
    const fixture = await createInspectionFixture();
    const outside = await createInspectionFixture();
    await new GitClient(fixture.root).run(["init"]);
    await fixture.write(".gitignore", ".claude/worktrees/\n");
    await fixture.writeJson("web/package.json", {
      prettier: { printWidth: 100 },
    });
    await fixture.writeJson(".claude/worktrees/old/package.json", {
      prettier: { printWidth: 150 },
    });
    await fixture.write(".claude/worktrees/old/.prettierignore", "src/\n");
    await fixture.symlink(outside.root, ".claude/worktrees/old/external");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.overrides).toHaveLength(1);
    expect(preview.overrides[0]).toMatchObject({
      files: ["web/**"],
      settings: { printWidth: 100 },
    });
    expect(preview.pathExclusions?.map((entry) => entry.basePath)).toEqual([
      ".",
    ]);
  });

  it("copies supported literal settings from JSON", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({ printWidth: 100, trailingComma: "es5" }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({
      printWidth: 100,
      trailingComma: "es5",
    });
    expect(preview.limitations).toEqual([]);
  });

  it("copies settings from package.json#prettier", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      prettier: { printWidth: 90, singleQuote: true },
    });

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({ printWidth: 90, singleQuote: true });
  });

  it("reports plugins and unsupported options as limitations", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({
        singleQuote: true,
        plugins: ["some-plugin"],
        parser: "babel",
      }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({ singleQuote: true });
    expect(preview.limitations.join("\n")).toMatch(/plugins/u);
    expect(preview.limitations.join("\n")).toMatch(/parser/u);
  });

  it("does not evaluate an executable config", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "3.9.6" },
    });
    await fixture.write(
      "prettier.config.mjs",
      "import { writeFileSync } from 'node:fs';\n" +
        "writeFileSync(new URL('./MARKER_IMPORT', import.meta.url), 'executed');\n" +
        "export default { printWidth: 123 };\n",
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({});
    expect(preview.limitations.join("\n")).toMatch(/executable|shared/u);
    expect(await markerExists(fixture.root, "MARKER_IMPORT")).toBe(false);
  });

  it("uses Prettier's executable configuration precedence", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "3.9.6" },
    });
    await fixture.write(
      ".prettierrc.cjs",
      "module.exports = { semi: false };\n",
    );
    await fixture.write(
      "prettier.config.js",
      "export default { singleQuote: true };\n",
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.executableConfigs).toEqual([
      { projectRoot: ".", configPath: "prettier.config.js" },
    ]);
  });

  it("uses Prettier 3.0 configuration precedence", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "3.0.3" },
    });
    await mkdir(join(fixture.root, "node_modules"), { recursive: true });
    await cp(
      join(process.cwd(), "node_modules", "prettier-3-0-3"),
      join(fixture.root, "node_modules", "prettier"),
      { recursive: true },
    );
    await fixture.write(
      ".prettierrc.cjs",
      "module.exports = { semi: false };\n",
    );
    await fixture.write(
      "prettier.config.js",
      "export default { singleQuote: true };\n",
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.executableConfigs).toEqual([
      { projectRoot: ".", configPath: ".prettierrc.cjs" },
    ]);
  });

  it("uses an exact declared version when the formatter is not installed", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "3.0.3" },
    });
    await fixture.write(".prettierrc.yaml", "semi: false\n");
    await fixture.write(".prettierrc.yml", "singleQuote: true\n");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toMatchObject({ semi: false });
    expect(preview.settings).not.toHaveProperty("singleQuote");
    expect(preview.limitations).toEqual([]);
  });

  it("reports ambiguous precedence without an installed formatter", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: ">=3.0.0 <4.0.0" },
    });
    await fixture.write(".prettierrc.yaml", "semi: false\n");
    await fixture.write(".prettierrc.yml", "singleQuote: true\n");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({});
    expect(preview.limitations).toContainEqual(
      expect.stringContaining("precedence"),
    );
  });

  it("reports version-dependent config availability without an installed formatter", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: ">=3.0.0 <4.0.0" },
    });
    await fixture.write("package.yaml", "prettier:\n  semi: false\n");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({});
    expect(preview.limitations).toContainEqual(
      expect.stringContaining("precedence"),
    );
  });

  it("selects package.yaml before executable configs when supported", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "3.9.6" },
    });
    await mkdir(join(fixture.root, "node_modules"), { recursive: true });
    await cp(
      join(process.cwd(), "node_modules", "prettier"),
      join(fixture.root, "node_modules", "prettier"),
      { recursive: true },
    );
    await fixture.write("package.yaml", "prettier:\n  semi: false\n");
    await fixture.write(
      "prettier.config.js",
      "export default { singleQuote: true };\n",
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toMatchObject({ semi: false });
    expect(preview.executableConfigs).toEqual([]);
  });

  it("reports a selected package.yaml shared configuration target", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "3.9.6" },
    });
    await mkdir(join(fixture.root, "node_modules"), { recursive: true });
    await cp(
      join(process.cwd(), "node_modules", "prettier"),
      join(fixture.root, "node_modules", "prettier"),
      { recursive: true },
    );
    await fixture.write("package.yaml", "prettier: '@org/prettier-config'\n");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.sharedConfigs).toEqual([
      {
        projectRoot: ".",
        configPath: "package.yaml",
        specifier: "@org/prettier-config",
      },
    ]);
    expect(preview.limitations).toContainEqual(
      expect.stringContaining("package.yaml Prettier field"),
    );
  });

  it("treats malformed configuration as a limitation, not a failure", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(".prettierrc.json", "{ not valid json");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({});
    expect(preview.limitations.join("\n")).toMatch(/could not be parsed/u);
  });

  it("materializes a nested config reset instead of inheriting", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({ singleQuote: true }),
    );
    await fixture.write(
      "packages/app/.prettierrc.json",
      JSON.stringify({ semi: false }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    const nested = preview.overrides.find((override) =>
      override.files.includes("packages/app/**"),
    );
    expect(nested?.settings).toMatchObject({
      semi: false,
      singleQuote: DEFAULT_FORMATTING_SETTINGS.singleQuote,
    });
  });

  it("materializes a nested empty config as a reset", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({ singleQuote: true }),
    );
    await fixture.write("packages/app/.prettierrc.json", "{}");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(
      preview.overrides.find((override) =>
        override.files.includes("packages/app/**"),
      )?.settings.singleQuote,
    ).toBe(false);
  });

  it("copies a nested config directory without a package manifest", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({ singleQuote: true }),
    );
    await fixture.write(
      "src/.prettierrc.json",
      JSON.stringify({ semi: false }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(
      preview.overrides.find((override) => override.files.includes("src/**")),
    ).toMatchObject({ settings: { semi: false, singleQuote: false } });
  });

  it("keeps workspace settings scoped when only a workspace configures Prettier", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.write(
      "packages/app/.prettierrc.json",
      JSON.stringify({ printWidth: 100, singleQuote: true }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({});
    const scoped = preview.overrides.filter((override) =>
      override.files.includes("packages/app/**"),
    );
    expect(scoped).toHaveLength(1);
    expect(scoped[0]?.settings).toMatchObject({
      printWidth: 100,
      singleQuote: true,
    });
  });

  it("is deterministic across repeat imports", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({ printWidth: 100, singleQuote: true }),
    );

    const first = await previewPrettierSettingsImport(fixture.root);
    const second = await previewPrettierSettingsImport(fixture.root);

    expect(second).toEqual(first);
  });
});
