import * as nativePrettier from "prettier";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { createProjectPrettierFixture } from "../../../helpers/project-prettier.js";

describe("project Prettier engine", () => {
  it.each(["3.0.3", "3.9.6"])(
    "preserves EditorConfig numeric ranges without a config with Prettier %s",
    async (prettierVersion) => {
      const fixture = await createProjectPrettierFixture({ prettierVersion });
      onTestFinished(() => fixture.dispose());
      await fixture.write(
        ".editorconfig",
        "root = true\n[file{1..12}.ts]\nquote_type = single\n",
      );
      await fixture.write("file10.ts", 'export const value = "hello";\n');
      await fixture.write("file13.ts", 'export const value = "hello";\n');
      await fixture.stage(".editorconfig", "file10.ts", "file13.ts");

      const session = await fixture.open({ source: "index", trust: true });

      await expect(session.classify("file10.ts")).resolves.toEqual({
        kind: "supported",
      });
      await expect(
        session.format("file10.ts", 'export const value = "hello";'),
      ).resolves.toEqual({
        kind: "formatted",
        text: "export const value = 'hello';\n",
      });
      await expect(
        session.format("file13.ts", 'export const value = "hello";'),
      ).resolves.toEqual({
        kind: "formatted",
        text: 'export const value = "hello";\n',
      });
    },
  );

  it.each(["3.0.3", "3.9.6"])(
    "bounds native EditorConfig lookup above the mirror with Prettier %s",
    async (prettierVersion) => {
      const fixture = await createProjectPrettierFixture({ prettierVersion });
      const outer = await mkdtemp(
        join(tmpdir(), "zedbee-editorconfig-parent-"),
      );
      onTestFinished(async () => {
        // Windows cannot remove the mirror while the formatter uses it as cwd.
        await fixture.dispose();
        await rm(outer, { recursive: true, force: true });
      });
      await writeFile(
        join(outer, ".editorconfig"),
        "root = true\n[*]\nquote_type = single\n",
      );
      await fixture.write(".editorconfig", "[*]\nindent_style = space\n");
      await fixture.write("value.ts", 'export const value = "hello";\n');
      await fixture.stage(".editorconfig", "value.ts");
      // Place the owned mirror below an unrelated EditorConfig, without
      // writing to a shared temporary-directory ancestor.
      vi.stubEnv("TMPDIR", outer);
      vi.stubEnv("TMP", outer);
      vi.stubEnv("TEMP", outer);
      try {
        const session = await fixture.open({ source: "index", trust: true });
        await expect(
          session.format("value.ts", 'export const value = "hello";'),
        ).resolves.toEqual({
          kind: "formatted",
          text: 'export const value = "hello";\n',
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("applies path-scoped and tab EditorConfig sections", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      ".editorconfig",
      [
        "root = true",
        "",
        "[*]",
        "indent_size = 4",
        "",
        "[*.{js,ts}]",
        "indent_size = tab",
        "tab_width = 6",
        "",
        "[*.md]",
        "max_line_length = 40",
        "",
        "[nested/*.ts]",
        "indent_style = space",
        "indent_size = 2",
      ].join("\n"),
    );
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.write("nested/value.ts", "export const value = 1;\n");
    await fixture.write("docs.md", "# a\n");
    await fixture.stage(
      ".editorconfig",
      "value.ts",
      "nested/value.ts",
      "docs.md",
    );

    const session = await fixture.open({ source: "index", trust: true });

    // indent_size=tab supplies a width; indent_style alone chooses tabs.
    const tsResult = await session.format(
      "value.ts",
      "function indented(){if(true){return 1}}\n",
    );
    expect(tsResult.kind).toBe("formatted");
    if (tsResult.kind === "formatted") {
      const options = await nativePrettier.resolveConfig(
        join(fixture.root, "value.ts"),
        { editorconfig: true },
      );
      expect(tsResult.text).toBe(
        await nativePrettier.format(
          "function indented(){if(true){return 1}}\n",
          { ...options, filepath: "value.ts" },
        ),
      );
      expect(tsResult.text).toContain("      if");
    }
    // [nested/*.ts] is path-scoped and wins over the shallower sections.
    const nested = await session.format(
      "nested/value.ts",
      "function indented(){if(true){return 2}}\n",
    );
    expect(nested.kind).toBe("formatted");
    if (nested.kind === "formatted") {
      expect(nested.text).not.toContain("\t");
      expect(nested.text).toContain("  ");
    }
    // [*.md] applies by file name at any depth with its own width.
    const md = await session.format("docs.md", "# a\n");
    expect(md.kind).toBe("formatted");
  });

  it("applies snapshot EditorConfig values when no Prettier config exists", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      ".editorconfig",
      "root = true\n\n[*]\nmax_line_length = 100\nindent_size = 4\n",
    );
    const args = Array.from({ length: 18 }, (_, index) => index + 1).join(", ");
    await fixture.write("value.ts", `export const value = value(${args});\n`);
    await fixture.stage(".editorconfig", "value.ts");

    const session = await fixture.open({ source: "index", trust: true });

    const result = await session.format(
      "value.ts",
      `export const value = value(${args});`,
    );
    expect(result.kind).toBe("formatted");
    if (result.kind !== "formatted") return;
    // Under the managed default print width of 80 this call would wrap; the
    // project's EditorConfig width of 100 keeps it on one line.
    expect(result.text.trim().split("\n")).toHaveLength(1);
  });
});

it("keeps native indentation semantics without a Prettier config", async () => {
  const fixture = await createProjectPrettierFixture();
  onTestFinished(() => fixture.dispose());
  await fixture.write(
    ".editorconfig",
    "root = true\n[*]\nindent_style = space\nindent_size = 2\ntab_width = 8\n",
  );
  await fixture.write("value.ts", "function x(){return 1;}");
  await fixture.stage(".editorconfig", "value.ts");
  const session = await fixture.open({ source: "index", trust: true });
  expect(await session.format("value.ts", "function x(){return 1;}")).toEqual({
    kind: "formatted",
    text: "function x() {\n  return 1;\n}\n",
  });
});
