import {
  orderedConfigEntries,
  previewPrettierSettingsImport,
} from "../../../../../src/features/init/domain/prettier/import.js";
import { configFileSchema } from "../../../../../src/core/configuration/schema.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createFilePolicyResolver } from "../../../../../src/core/configuration/file-policy.js";
import { resolveConfig } from "../../../../../src/core/configuration/profiles.js";
import * as prettier from "prettier";
import { createInspectionFixture } from "../../../../core/project/fixture.js";
import { copiedSettings } from "./import-fixture.js";

describe("previewPrettierSettingsImport", () => {
  it("preserves scoped overrides in order", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({
        printWidth: 100,
        trailingComma: "es5",
        overrides: [{ files: "*.md", options: { printWidth: 80 } }],
      }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.settings).toEqual({
      printWidth: 100,
      trailingComma: "es5",
    });
    expect(preview.overrides).toEqual([
      {
        files: ["**/*.md"],
        excludeFiles: [],
        settings: { printWidth: 80 },
      },
    ]);
  });

  it("copies override exclusions without excluding files from formatting", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({
        overrides: [
          {
            files: "*.md",
            excludeFiles: "generated/*.md",
            options: { printWidth: 80 },
          },
        ],
      }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.overrides).toEqual([
      {
        files: ["**/*.md"],
        excludeFiles: [],
        settings: { printWidth: 80 },
      },
    ]);
    expect(preview.limitations).toEqual([]);
  });

  it("translates basename override patterns relative to their config directory", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({
        printWidth: 100,
        overrides: [{ files: "*.md", options: { printWidth: 80 } }],
      }),
    );

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.overrides).toContainEqual({
      files: ["**/*.md"],
      excludeFiles: [],
      settings: { printWidth: 80 },
    });
  });

  it("copies ignore files for nested projects too", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", {
      name: "root",
      private: true,
      workspaces: ["packages/*"],
    });
    await fixture.writeJson("packages/app/package.json", { name: "app" });
    await fixture.write(
      "packages/app/.prettierrc.json",
      JSON.stringify({ printWidth: 100 }),
    );
    await fixture.write("packages/app/.prettierignore", "dist\n");

    const preview = await previewPrettierSettingsImport(fixture.root);

    expect(preview.pathExclusions).toEqual([
      expect.objectContaining({
        basePath: "packages/app",
        files: ["dist", ""],
      }),
    ]);
    expect(preview.limitations).toEqual([]);
  });
});

it("copies ignore rules as ordered formatting-only exclusions with their original root", async () => {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", {
    name: "app",
    workspaces: ["packages/*"],
  });
  await fixture.writeJson("packages/web/package.json", { name: "web" });
  await fixture.write(".prettierignore", "# generated\n*.ts\n!keep.ts\n");
  await fixture.write("packages/web/.prettierignore", "/build/\n");
  const preview = await previewPrettierSettingsImport(fixture.root);
  expect(preview.pathExclusions).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        syntax: "gitignore",
        basePath: ".",
        files: ["# generated", "*.ts", "!keep.ts", ""],
        checks: ["formatting"],
      }),
      expect.objectContaining({
        syntax: "gitignore",
        basePath: "packages/web",
        files: ["/build/", ""],
        checks: ["formatting"],
      }),
    ]),
  );
  expect(preview.limitations).toEqual([]);
});

it("matches native Prettier ignore decisions after copying, including negation and escaping", async () => {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "app" });
  const patterns =
    "# comment\n*.ts\n!keep.ts\n/root.js\nbuild/\n!build/keep.js\nUPPER.js\n\\#literal.js\n\\!literal.js\nspace\\ .js\n";
  await fixture.write(".prettierignore", patterns);
  await fixture.write(".gitignore", "/keep.ts\n");
  const preview = await previewPrettierSettingsImport(fixture.root);
  const config = resolveConfig(
    configFileSchema.parse({
      schemaVersion: 2,
      exclusions: preview.pathExclusions,
    }),
  );
  const resolve = createFilePolicyResolver(config, {
    files: new Map(),
    isEmpty: true,
    containsAddedLine: () => false,
  });
  for (const file of [
    "drop.ts",
    "keep.ts",
    "nested/keep.ts",
    "root.js",
    "nested/root.js",
    "build/keep.js",
    "upper.js",
    "#literal.js",
    "!literal.js",
    "space .js",
  ]) {
    const native = await prettier.getFileInfo(join(fixture.root, file), {
      ignorePath: [
        join(fixture.root, ".prettierignore"),
        join(fixture.root, ".gitignore"),
      ],
      resolveConfig: false,
    });
    expect(resolve("formatting", file, "target").severity === "off", file).toBe(
      native.ignored,
    );
  }
});

it("does not broaden an override with malformed exclusions", async () => {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "app" });
  await fixture.writeJson(".prettierrc.json", {
    overrides: [
      { files: "*.ts", excludeFiles: 42, options: { singleQuote: true } },
    ],
  });
  const preview = await previewPrettierSettingsImport(fixture.root);
  expect(preview.overrides).toEqual([]);
  expect(preview.limitations.join("\n")).toMatch(/excludeFiles/u);
});

describe("native override copy matching", () => {
  it.each([
    { files: "**/*.ts", excludeFiles: "a.ts" },
    { files: "*.ts", excludeFiles: "src/*.ts" },
    { files: "*.ts", excludeFiles: "**/a.ts" },
    { files: "*.ts", excludeFiles: "./a.ts" },
    { files: "*.ts", excludeFiles: "./**/a.ts" },
    { files: "*.ts", excludeFiles: "././a.ts" },
    { files: "*.ts", excludeFiles: "././**/a.ts" },
    { files: "*.ts", excludeFiles: "**/./a.ts" },
    { files: "*.ts", excludeFiles: "./**/./a.ts" },
    { files: ["*.ts", "src/**/*.ts"], excludeFiles: "./a.ts" },
    { files: ["*.ts", "src/**/*.ts"], excludeFiles: "./**/a.ts" },
    { files: ["*.ts", "src/**/*.ts"], excludeFiles: "./**/./a.ts" },
    { files: "**/./*.ts", excludeFiles: [] },
    { files: "**/*.ts", excludeFiles: "./**/./a.ts" },
    { files: "*.ts", excludeFiles: "a.ts/**" },
    { files: ["!*.ts", "src/*.ts"], excludeFiles: "a.js" },
    { files: ["*.js", "src/**/*.ts"], excludeFiles: "a.ts" },
    { files: "!*.ts", excludeFiles: [] },
    { files: "!!*.ts", excludeFiles: [] },
    { files: "!(*.ts)", excludeFiles: [] },
    { files: "!src/*.ts", excludeFiles: "a.js" },
  ])("preserves native include groups for %j", async (patterns) => {
    for (const scope of ["", "nested/"]) {
      const fixture = await createInspectionFixture();
      await fixture.writeJson("package.json", { name: "app" });
      await fixture.writeJson(`${scope}.prettierrc.json`, {
        overrides: [{ ...patterns, options: { singleQuote: true } }],
      });
      for (const file of [
        "a.ts",
        "a.js",
        "src/a.ts",
        "src/a.js",
        "src/b.ts",
        "deep/a.js",
      ]) {
        const path = `${scope}${file}`;
        const copied = await copiedSettings(fixture.root, path);
        for (const moduleName of ["prettier", "prettier-3-0-3"]) {
          const native = (await import(moduleName)) as typeof prettier;
          const expected = await native.resolveConfig(join(fixture.root, path));
          expect(copied.singleQuote, `${moduleName}: ${path}`).toBe(
            expected?.singleQuote ?? false,
          );
        }
      }
      if (scope)
        expect(
          (await copiedSettings(fixture.root, "outside.js")).singleQuote,
        ).toBe(false);
    }
  });

  it("reports nonrepresentable negated exclusions instead of silently changing them", async () => {
    const fixture = await createInspectionFixture();
    await fixture.writeJson("package.json", { name: "app" });
    await fixture.writeJson(".prettierrc.json", {
      overrides: [
        {
          files: "**/*.ts",
          excludeFiles: "!a.ts",
          options: { singleQuote: true },
        },
      ],
    });
    const preview = await previewPrettierSettingsImport(fixture.root);
    expect(preview.limitations.join("\n")).toMatch(/negated.*excludeFiles/i);
  });
});

it("discloses basename exclusions with slash-containing alternatives", async () => {
  const fixture = await createInspectionFixture();
  await fixture.writeJson("package.json", { name: "app" });
  await fixture.writeJson(".prettierrc.json", {
    overrides: [
      {
        files: "*.ts",
        excludeFiles: "{src/,}a.ts",
        options: { singleQuote: true },
      },
    ],
  });
  const preview = await previewPrettierSettingsImport(fixture.root);
  expect(preview.limitations.join("\n")).toMatch(/basename.*excludeFiles/i);
});

it("orders nested Prettier requests and retains the original shared declaration", () => {
  const a = {
    projectRoot: "packages/app",
    configPath: "packages/app/.prettierrc",
    specifier: "first",
  };
  const nested = {
    projectRoot: "packages/app/sub",
    configPath: "packages/app/sub/.prettierrc",
    specifier: "nested",
  };
  const root = {
    projectRoot: ".",
    configPath: ".prettierrc",
    specifier: "root",
  };
  expect(
    orderedConfigEntries([nested, a, root, { ...a, specifier: "later" }]),
  ).toEqual([root, a, nested]);
  expect(orderedConfigEntries([a, a])[0]).toBe(a);
});
