import { previewPrettierSettingsImport } from "../../../../../src/features/init/domain/prettier/import.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as prettier from "prettier";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import { copiedSettings } from "./import-fixture.js";

describe("previewPrettierSettingsImport", () => {
  it("fills omitted settings from applicable root .editorconfig values", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".editorconfig",
      "root = true\n\n[*]\nindent_style = space\nindent_size = 4\nmax_line_length = 110\nend_of_line = lf\n",
    );
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({ printWidth: 100 }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({
      printWidth: 100,
      tabWidth: 4,
      useTabs: false,
      endOfLine: "lf",
    });
  });

  it.each([
    ["the Prettier configuration sets the width", { printWidth: 100 }, []],
    [
      "nothing else sets the width",
      {},
      [expect.stringContaining("max_line_length=off")],
    ],
  ])(
    "reports an unlimited EditorConfig width only when it applies: %s",
    async (_case, config: { printWidth?: number }, limitations) => {
      const fixture = await createInspectionFixture();
      await fixture.writeJson("package.json", { name: "app" });
      await fixture.write(".prettierrc.json", JSON.stringify(config));
      await fixture.write(
        ".editorconfig",
        "root = true\n\n[*]\nmax_line_length = off\n[*.md]\nmax_line_length = off\n",
      );

      const preview = await previewPrettierSettingsImport(fixture.root);

      expect([...new Set(preview.limitations)]).toEqual(limitations);
      expect(preview.settings).toEqual(config);
      const file = join(fixture.root, "notes.md");
      await expect(
        prettier.resolveConfig(file, { editorconfig: true }),
      ).resolves.toMatchObject({ printWidth: config.printWidth ?? Infinity });
    },
  );

  it("copies path-scoped EditorConfig values as managed overrides", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(".prettierrc.json", "{}");
    await fixture.write(
      ".editorconfig",
      "root = true\n\n[*.ts]\nindent_size = 4\n",
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.overrides).toContainEqual({
      files: ["**/*.ts"],
      excludeFiles: [],
      settings: { tabWidth: 4 },
    });
  });

  it("keeps configuration-file values above .editorconfig values", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".editorconfig",
      "root = true\n\n[*]\nindent_size = 4\n",
    );
    await fixture.write(".prettierrc.json", JSON.stringify({ tabWidth: 2 }));

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({ tabWidth: 2 });
  });

  it("applies the nearest .editorconfig file over an ancestor", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.write(
      ".editorconfig",
      "root = true\n\n[*]\nindent_size = 4\n",
    );
    await fixture.write("packages/app/.editorconfig", "[*]\nindent_size = 2\n");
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
      tabWidth: 2,
    });
  });
});

describe("EditorConfig copy fidelity", () => {
  it.each([
    {
      name: "without a Prettier config",
      config: undefined,
      editor: ".editorconfig",
      file: "value.ts",
    },
    {
      name: "below a Prettier config",
      config: {},
      editor: "src/.editorconfig",
      file: "src/value.ts",
    },
  ])("copies EditorConfig $name", async ({ config, editor, file }) => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", {
      name: "app",
      devDependencies: { prettier: "^3.0.0" },
    });
    if (config) await f.writeJson(".prettierrc.json", config);
    await f.write(editor, "root = true\n[*]\nindent_size = 4\n");
    await f.write(file, "const x=1");
    expect(
      (await prettier.resolveConfig(join(f.root, file), { editorconfig: true }))
        ?.tabWidth,
    ).toBe(4);
    expect((await copiedSettings(f.root, file)).tabWidth).toBe(4);
  });
  it("preserves later universal sections over earlier scoped sections", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      "root = true\n[*.ts]\nindent_size = 4\n[*]\nindent_size = 2\n",
    );
    expect((await copiedSettings(f.root, "value.ts")).tabWidth).toBe(2);
  });
  it("keeps native options above nested EditorConfig values", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", { tabWidth: 6 });
    await f.write("src/.editorconfig", "[*]\nindent_size = 4\n");
    expect((await copiedSettings(f.root, "src/value.ts")).tabWidth).toBe(6);
  });
  it("uses indent_size for space indentation regardless of property order", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      "[*]\nindent_style = space\nindent_size = 2\ntab_width = 8\n",
    );
    expect((await copiedSettings(f.root, "value.ts")).tabWidth).toBe(2);
  });

  it("keeps dependent indentation properties across repeated scoped sections", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      [
        "root = true",
        "[*.ts]",
        "indent_style = space",
        "indent_size = 2",
        "[*.ts]",
        "tab_width = 8",
        "",
      ].join("\n"),
    );
    expect(
      (
        await prettier.resolveConfig(join(f.root, "value.ts"), {
          editorconfig: true,
        })
      )?.tabWidth,
    ).toBe(2);
    expect((await copiedSettings(f.root, "value.ts")).tabWidth).toBe(2);
  });

  it("lets a later universal section replace earlier scoped indentation", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      [
        "root = true",
        "[*.ts]",
        "indent_style = space",
        "indent_size = 2",
        "[*]",
        "indent_style = tab",
        "tab_width = 8",
        "[*.ts]",
        "tab_width = 4",
        "",
      ].join("\n"),
    );
    const native = await prettier.resolveConfig(join(f.root, "value.ts"), {
      editorconfig: true,
    });
    expect(native?.useTabs).toBe(true);
    expect(native?.tabWidth).toBe(8);
    const copied = await copiedSettings(f.root, "value.ts");
    expect(copied.useTabs).toBe(true);
    expect(copied.tabWidth).toBe(8);
  });

  it("inherits dependent indentation across ancestor EditorConfig files", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      "root = true\n[*.ts]\nindent_style = space\nindent_size = 2\n",
    );
    await f.write("src/.editorconfig", "[*.ts]\ntab_width = 8\n");
    const native = await prettier.resolveConfig(join(f.root, "src/value.ts"), {
      editorconfig: true,
    });
    expect(native?.tabWidth).toBe(2);
    expect((await copiedSettings(f.root, "src/value.ts")).tabWidth).toBe(2);
  });

  it("reports dependent indentation that crosses overlapping scoped sections", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      [
        "root = true",
        "[*.ts]",
        "indent_style = space",
        "indent_size = 2",
        "[src/**]",
        "tab_width = 8",
        "",
      ].join("\n"),
    );
    expect(
      (
        await prettier.resolveConfig(join(f.root, "src/value.ts"), {
          editorconfig: true,
        })
      )?.tabWidth,
    ).toBe(2);

    const imported = await previewPrettierSettingsImport(f.root);
    expect(imported.limitations).toContainEqual(
      expect.stringContaining("overlapping scoped sections"),
    );
  });

  it("does not report independent disjoint indentation scopes", async () => {
    const f = await createInspectionFixture();
    await f.writeJson("package.json", { name: "app" });
    await f.writeJson(".prettierrc.json", {});
    await f.write(
      ".editorconfig",
      [
        "root = true",
        "[*.ts]",
        "indent_style = space",
        "indent_size = 2",
        "[*.js]",
        "indent_style = space",
        "indent_size = 4",
        "",
      ].join("\n"),
    );

    const imported = await previewPrettierSettingsImport(f.root);

    expect(imported.limitations).toEqual([]);
    expect((await copiedSettings(f.root, "value.ts")).tabWidth).toBe(2);
    expect((await copiedSettings(f.root, "value.js")).tabWidth).toBe(4);
  });
});

it("does not replay universal indentation after a scoped indentation override", async () => {
  const f = await createInspectionFixture();
  await f.writeJson("package.json", { name: "app" });
  await f.writeJson(".prettierrc.json", {});
  await f.write(
    ".editorconfig",
    "[*]\nindent_size=2\n[*.ts]\nindent_size=4\n[*]\nmax_line_length=100\n",
  );
  expect((await copiedSettings(f.root, "value.ts")).tabWidth).toBe(4);
});

it.each(["prettier", "prettier-3-0-3"])(
  "discloses escaped config patterns intersecting EditorConfig scopes for %s",
  async (moduleName) => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.writeJson(".prettierrc.json", {
      overrides: [{ files: "some\\ dir/*.ts", options: { singleQuote: true } }],
    });
    await fixture.write(
      "some dir/.editorconfig",
      "[*]\nmax_line_length = 120\n",
    );
    const native = (await import(moduleName)) as typeof prettier;
    expect(
      await native.resolveConfig(join(fixture.root, "some dir/a.ts"), {
        editorconfig: true,
      }),
    ).toMatchObject({ singleQuote: true, printWidth: 120 });
    const preview = await previewPrettierSettingsImport(fixture.root);
    expect(preview.limitations.join("\n")).toMatch(
      /cannot be copied into EditorConfig scope some dir exactly/,
    );
  },
);
