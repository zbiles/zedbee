import { cp, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { describe, expect, it, onTestFinished } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { resolveProjectPrettierInstallation } from "#src/features/formatting/data/project-installation.js";
import { requireProjectPrettierTrust } from "#src/features/formatting/data/project-trust.js";
import { createProjectPrettierFixture } from "#test/helpers/project-prettier.js";
import { buildSnapshotPair } from "#src/core/git/snapshot/build.js";
import { GitClient } from "#src/core/git/client.js";
import { FIXTURE_PLUGIN } from "#test/helpers/project-prettier.js";

const repositoryPackageRoot = fileURLToPath(
  new URL("../../../..", import.meta.url),
);

describe("project Prettier engine", () => {
  it("classifies supported and unsupported paths without source content", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(".prettierrc.json", "{}");
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.write("asset.bin", "not source\n");
    await fixture.stage(".prettierrc.json", "value.ts", "asset.bin");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(session.classify("value.ts")).resolves.toEqual({
      kind: "supported",
      configFile: ".prettierrc.json",
    });
    await expect(session.classify("asset.bin")).resolves.toEqual({
      kind: "ignored",
      reason: "unsupported",
    });
  });

  it("honors an explicit parser for a file without an inferred parser", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      ".prettierrc.json",
      JSON.stringify({
        overrides: [{ files: "*.custom", options: { parser: "typescript" } }],
      }),
    );
    await fixture.write("value.custom", "const value=1");
    await fixture.stage(".prettierrc.json", "value.custom");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(session.classify("value.custom")).resolves.toEqual({
      kind: "supported",
      configFile: ".prettierrc.json",
    });
    await expect(
      session.format("value.custom", "const value=1"),
    ).resolves.toEqual({
      kind: "formatted",
      text: "const value = 1;\n",
    });
  });

  it("uses index config rather than an unstaged edit", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(".prettierrc.json", '{"singleQuote":true}');
    await fixture.write("value.ts", 'export const value = "hello";\n');
    await fixture.stage(".prettierrc.json", "value.ts");
    await fixture.write(".prettierrc.json", '{"singleQuote":false}');

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.format("value.ts", 'export const value = "hello";'),
    ).resolves.toEqual({
      kind: "formatted",
      text: "export const value = 'hello';\n",
    });
  });

  it.each(["3.0.3", "3.9.6"])(
    "preserves a symlinked snapshot config with Prettier %s",
    async (prettierVersion) => {
      const fixture = await createProjectPrettierFixture({ prettierVersion });
      onTestFinished(() => fixture.dispose());
      await fixture.write("config.json", '{"singleQuote":true}');
      await symlink("config.json", join(fixture.root, ".prettierrc.json"));
      await fixture.write("value.ts", 'export const value = "hello";\n');
      await fixture.stage(".prettierrc.json", "config.json", "value.ts");
      await fixture.write("config.json", '{"singleQuote":false}');

      const session = await fixture.open({ source: "index", trust: true });

      await expect(session.classify("value.ts")).resolves.toEqual({
        kind: "supported",
        configFile: ".prettierrc.json",
      });
      await expect(
        session.format("value.ts", 'export const value = "hello";'),
      ).resolves.toEqual({
        kind: "formatted",
        text: "export const value = 'hello';\n",
      });
    },
  );

  it("does not execute a config without consent", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "prettier.config.mjs",
      "import { writeFileSync } from 'node:fs';\n" +
        "writeFileSync(new URL('./MARKER_EXECUTED', import.meta.url), 'executed');\n" +
        "throw new Error('CONFIG_EXECUTED');\n",
    );
    await fixture.stage("prettier.config.mjs");

    await expect(
      fixture.open({ source: "index", trust: false }),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_TRUST_REQUIRED" });
    expect(await fixture.markerExists()).toBe(false);
  });

  it("committed inputs win over a conflicting staged config", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(".prettierrc.json", '{"singleQuote":true}');
    await fixture.write("value.ts", 'export const value = "hello";\n');
    await fixture.commit();
    await fixture.write(".prettierrc.json", '{"singleQuote":false}');
    await fixture.stage(".prettierrc.json");

    const session = await fixture.open({ source: "commit", trust: true });

    await expect(
      session.format("value.ts", 'export const value = "hello";'),
    ).resolves.toEqual({
      kind: "formatted",
      text: "export const value = 'hello';\n",
    });
  });

  it.each([
    {
      label: "ESM",
      config: "prettier.config.mjs",
      helper: "format-options.mjs",
      configSource:
        "import options from './format-options.mjs';\nexport default options;\n",
      initialHelper: "export default { singleQuote: true };\n",
      changedHelper: "export default { singleQuote: false };\n",
    },
    {
      label: "CJS",
      config: "prettier.config.cjs",
      helper: "format-options.cjs",
      configSource: "module.exports = require('./format-options.cjs');\n",
      initialHelper: "module.exports = { singleQuote: true };\n",
      changedHelper: "module.exports = { singleQuote: false };\n",
    },
  ])(
    "keeps unstaged $label helper edits outside the index snapshot",
    async (entry) => {
      const fixture = await createProjectPrettierFixture();
      onTestFinished(() => fixture.dispose());
      await fixture.write(entry.config, entry.configSource);
      await fixture.write(entry.helper, entry.initialHelper);
      await fixture.write("value.ts", 'export const value = "hello";\n');
      await fixture.stage(entry.config, entry.helper, "value.ts");
      await fixture.write(entry.helper, entry.changedHelper);

      const session = await fixture.open({ source: "index", trust: true });

      await expect(
        session.format("value.ts", 'export const value = "hello";'),
      ).resolves.toEqual({
        kind: "formatted",
        text: "export const value = 'hello';\n",
      });
    },
  );

  it("does not substitute bundled formatting for a missing plugin", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      ".prettierrc.json",
      '{"plugins":["missing-fixture-plugin"]}',
    );
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.stage(".prettierrc.json", "value.ts");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.format("value.ts", "export const value = 1;"),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_PLUGIN_MISSING" });
  });

  it("imports representable values from a consented executable config", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "prettier.config.mjs",
      "export default {" +
        " singleQuote: true," +
        " printWidth: 100," +
        " overrides: [{ files: '*.md', options: { printWidth: 80 } }]," +
        " plugins: []" +
        " };\n",
    );
    await fixture.stage("prettier.config.mjs");

    const session = await fixture.open({ source: "index", trust: true });
    const imported = await session.readConfigForImport("prettier.config.mjs");

    expect(imported.settings).toMatchObject({
      singleQuote: true,
      printWidth: 100,
    });
    expect(imported.overrides).toEqual([
      {
        files: "*.md",
        settings: { printWidth: 80 },
      },
    ]);
    expect(imported.limitations).toEqual([]);
  });

  it("runs a real plugin through the snapshot workspace remap", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "package.json",
      `${JSON.stringify(
        {
          name: "prettier-fixture",
          private: true,
          workspaces: ["packages/*"],
          devDependencies: {
            prettier: "^3.0.0",
            "fixture-plugin": "*",
          },
        },
        null,
        2,
      )}\n`,
    );
    await fixture.write(
      "packages/fixture-plugin/package.json",
      '{"name":"fixture-plugin","version":"1.0.0","type":"module","main":"index.mjs"}',
    );
    await fixture.write("packages/fixture-plugin/index.mjs", FIXTURE_PLUGIN);
    await fixture.write(".prettierrc.json", '{"plugins":["fixture-plugin"]}');
    await fixture.write("value.fixturetxt", "anything");
    // npm-style workspace link: node_modules/fixture-plugin -> packages/fixture-plugin
    await symlink(
      join(fixture.root, "packages", "fixture-plugin"),
      join(fixture.root, "node_modules", "fixture-plugin"),
      "dir",
    );
    await fixture.stage(
      "package.json",
      ".prettierrc.json",
      "value.fixturetxt",
      "packages/fixture-plugin/package.json",
      "packages/fixture-plugin/index.mjs",
    );

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.format("value.fixturetxt", "anything"),
    ).resolves.toEqual({ kind: "formatted", text: "FIXTURE\n" });
  });

  it.each([
    [".prettierignore", "web/generated", "prettierignore"],
    [".gitignore", "web/generated", "gitignore"],
    ["web/.prettierignore", "generated", "prettierignore"],
  ])("applies %s to a file in a workspace", async (ignore, line, reason) => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "web/package.json",
      '{"name":"web","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await fixture.write(ignore, `${line}\n`);
    await fixture.write("web/generated/a.ts", "export const a=1");
    await fixture.write("web/a.ts", "export const a=1");
    await fixture.stage("web/package.json", ignore, "web/a.ts");
    await new GitClient(fixture.root).run([
      "add",
      "--force",
      "web/generated/a.ts",
    ]);
    const session = await fixture.open({
      source: "index",
      trust: true,
      projectRoot: "web",
    });
    await expect(session.classify("web/generated/a.ts")).resolves.toEqual({
      kind: "ignored",
      reason,
    });
    await expect(session.classify("web/a.ts")).resolves.toMatchObject({
      kind: "supported",
    });
  });

  it("gives a nested-project plugin the mirrored source filepath", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "web/package.json",
      '{"name":"web","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await fixture.write("web/.prettierrc.json", '{"plugins":["./plugin.mjs"]}');
    await fixture.write(
      "web/plugin.mjs",
      [
        'import { existsSync } from "node:fs";',
        'import { dirname, join } from "node:path";',
        'export const languages=[{name:"Fixture",parsers:["fixture"],extensions:[".fixturetxt"]}];',
        'export const parsers={fixture:{parse:()=>({}),astFormat:"fixture",locStart:()=>0,locEnd:()=>0}};',
        'export const printers={fixture:{print:(_path,options)=>existsSync(join(dirname(options.filepath),"sibling.txt"))?"FOUND\\n":"MISSING\\n"}};',
      ].join("\n"),
    );
    await fixture.write("web/sibling.txt", "present\n");
    await fixture.write("web/value.fixturetxt", "anything");
    await fixture.stage(
      "web/package.json",
      "web/.prettierrc.json",
      "web/plugin.mjs",
      "web/sibling.txt",
      "web/value.fixturetxt",
    );

    const session = await fixture.open({
      source: "index",
      trust: true,
      projectRoot: "web",
    });

    await expect(
      session.format("web/value.fixturetxt", "anything"),
    ).resolves.toEqual({ kind: "formatted", text: "FOUND\n" });
  });

  it("follows a pnpm-style installation link outside the repository", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    const store = await mkdtemp(join(tmpdir(), "zedbee-pnpm-store-"));
    onTestFinished(() => rm(store, { recursive: true, force: true }));
    await rm(join(fixture.root, "node_modules", "prettier"), {
      recursive: true,
      force: true,
    });
    await cp(
      join(repositoryPackageRoot, "node_modules", "prettier"),
      join(store, "prettier"),
      { recursive: true },
    );
    await symlink(
      join(store, "prettier"),
      join(fixture.root, "node_modules", "prettier"),
      "dir",
    );
    await fixture.write(".prettierrc.json", '{"singleQuote":true}');
    await fixture.write("value.ts", 'export const value = "hello";\n');
    await fixture.stage(".prettierrc.json", "value.ts");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.format("value.ts", 'export const value = "hello";'),
    ).resolves.toEqual({
      kind: "formatted",
      text: "export const value = 'hello';\n",
    });
  });

  it("uses a genuinely provisioned Prettier 3.0.3 installation", async () => {
    const fixture = await createProjectPrettierFixture({
      prettierVersion: "3.0.3",
    });
    onTestFinished(() => fixture.dispose());
    await fixture.write(".prettierrc.json", '{"singleQuote":true}');
    await fixture.write("value.ts", 'export const value = "hello";\n');
    await fixture.stage(".prettierrc.json", "value.ts");

    const session = await fixture.open({ source: "index", trust: true });

    await expect(
      session.format("value.ts", 'export const value = "hello";'),
    ).resolves.toEqual({
      kind: "formatted",
      text: "export const value = 'hello';\n",
    });
  });

  it("rejects an installation whose version violates the declared range", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "package.json",
      `${JSON.stringify({
        name: "prettier-fixture",
        private: true,
        devDependencies: { prettier: "3.0.3" },
      })}\n`,
    );
    await fixture.write("value.ts", "export const value = 1;\n");
    await fixture.stage("package.json", "value.ts");

    const git = new GitClient(fixture.root);
    const snapshot = await buildSnapshotPair(fixture.root, git);
    onTestFinished(() => snapshot.cleanup());
    await requireProjectPrettierTrust(fixture.root, ".", true);

    await expect(
      resolveProjectPrettierInstallation(fixture.root, ".", snapshot.targetDir),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_VERSION_UNSUPPORTED" });
  });

  it("reports every dropped value from a consented executable configuration", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "prettier.config.mjs",
      [
        "const config = { printWidth: 90, semi: false };",
        "config.self = config;",
        "config.plugins = ['a-plugin'];",
        "config.parser = 'babel';",
        "config.mystery = () => 2;",
        "Object.defineProperty(config, 'guarded', { get() { return 1; }, enumerable: true });",
        "export default config;",
      ].join("\n"),
    );
    await fixture.stage("prettier.config.mjs");

    const session = await fixture.open({ source: "index", trust: true });
    const imported = await session.readConfigForImport("prettier.config.mjs");

    expect(imported.settings).toEqual({ printWidth: 90, semi: false });
    const joined = imported.limitations.join("\n");
    expect(joined).toMatch(/plugins/u);
    expect(joined).toMatch(/"parser"/u);
    expect(joined).toMatch(/"mystery"/u);
    expect(joined).toMatch(/accessor|non-data/u);
    expect(joined).toMatch(/"guarded"/u);
    expect(joined).toMatch(/"self"/u);
  });

  it("preserves executable override exclusions for copying", async () => {
    const fixture = await createProjectPrettierFixture();
    onTestFinished(() => fixture.dispose());
    await fixture.write(
      "prettier.config.mjs",
      "export default { overrides: [{ files: '*.md', excludeFiles: 'generated/*.md', options: { printWidth: 80 } }] };\n",
    );
    await fixture.stage("prettier.config.mjs");

    const session = await fixture.open({ source: "index", trust: true });
    const imported = await session.readConfigForImport("prettier.config.mjs");

    expect(imported.overrides).toEqual([
      {
        files: "*.md",
        excludeFiles: "generated/*.md",
        settings: { printWidth: 80 },
      },
    ]);
    expect(imported.limitations).toEqual([]);
  });
});
