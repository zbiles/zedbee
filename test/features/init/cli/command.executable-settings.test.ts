import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { createFilePolicyResolver } from "../../../../src/core/configuration/file-policy.js";
import { configFileSchema } from "../../../../src/core/configuration/schema.js";
import { resolveConfig } from "../../../../src/core/configuration/profiles.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseJsonc } from "jsonc-parser";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { packageRoot, terminal, dependencies } from "./command-fixture.js";

async function stagePrettierWorkspace(
  repository: Awaited<ReturnType<typeof createGitRepository>>,
) {
  await repository.git([
    "add",
    "--",
    "package.json",
    "packages/app/package.json",
  ]);
  await mkdir(join(repository.root, "node_modules"), { recursive: true });
  await cp(
    join(packageRoot(), "node_modules", "prettier"),
    join(repository.root, "node_modules", "prettier"),
    { recursive: true },
  );
}

describe("executeInitCommand", () => {
  it("evaluates a consented executable configuration against the previewed working copy", async () => {
    const repository = await createGitRepository("zedbee-init-copy-exec-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.git(["add", "--", "package.json"]);
    await mkdir(join(repository.root, "node_modules"), { recursive: true });
    await cp(
      join(packageRoot(), "node_modules", "prettier"),
      join(repository.root, "node_modules", "prettier"),
      { recursive: true },
    );
    // The executable config is untracked: a Git-index snapshot would not
    // contain it, but setup evaluates exactly the previewed working copy.
    await repository.write(
      "prettier.config.mjs",
      "export default { singleQuote: true, printWidth: 120 };\n",
    );
    await repository.write(
      ".editorconfig",
      "root = true\n[*]\nindent_size = 4\n",
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"printWidth": 120');
    expect(config).toContain('"singleQuote": true');
    expect(config).toContain('"tabWidth": 4');
  });

  it("keeps nested data configuration when evaluating a root executable configuration", async () => {
    const repository = await createGitRepository(
      "zedbee-init-copy-exec-nested-",
    );
    await repository.write(
      "package.json",
      JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { prettier: "^3.0.0" },
      }),
    );
    await repository.write("packages/app/package.json", '{"name":"app"}');
    await repository.write("packages/app/.prettierrc.json", '{"semi":false}');
    await repository.write(
      "prettier.config.mjs",
      "export default { singleQuote: true };\n",
    );
    await stagePrettierWorkspace(repository);
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"singleQuote": true');
    expect(config).toContain('"packages/app/**"');
    expect(config).toContain('"semi": false');
  });

  it("evaluates every consented executable configuration scope", async () => {
    const repository = await createGitRepository(
      "zedbee-init-copy-exec-scopes-",
    );
    await repository.write(
      "package.json",
      JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { prettier: "^3.0.0" },
      }),
    );
    await repository.write(
      "packages/app/package.json",
      JSON.stringify({
        name: "app",
        devDependencies: { prettier: "^3.0.0" },
      }),
    );
    await repository.write(
      "prettier.config.mjs",
      "export default { singleQuote: true };\n",
    );
    await repository.write(
      "packages/app/prettier.config.mjs",
      "export default { semi: false, tabWidth: 3 };\n",
    );
    await stagePrettierWorkspace(repository);
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"singleQuote": true');
    expect(config).toContain('"packages/app/**"');
    expect(config).toContain('"semi": false');
    expect(config).toContain('"tabWidth": 3');
  });

  it("evaluates every executable configuration directory in one project", async () => {
    const repository = await createGitRepository(
      "zedbee-init-copy-exec-directories-",
    );
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    await repository.write(
      "src/prettier.config.mjs",
      "export default { semi: false, tabWidth: 3 };\n",
    );
    await repository.git(["add", "--", "package.json"]);
    await mkdir(join(repository.root, "node_modules"), { recursive: true });
    await cp(
      join(packageRoot(), "node_modules", "prettier"),
      join(repository.root, "node_modules", "prettier"),
      { recursive: true },
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"singleQuote": true');
    expect(config).toContain('"src/**"');
    expect(config).toContain('"semi": false');
    expect(config).toContain('"tabWidth": 3');
  });

  it("evaluates a nested package-exported shared configuration in its scope", async () => {
    const repository = await createGitRepository(
      "zedbee-init-copy-shared-scope-",
    );
    await repository.write(
      "package.json",
      JSON.stringify({
        name: "fixture",
        private: true,
        workspaces: ["packages/*"],
        devDependencies: { prettier: "^3.0.0" },
      }),
    );
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    await repository.write(
      "packages/app/package.json",
      JSON.stringify({
        name: "app",
        devDependencies: {
          prettier: "^3.0.0",
          "@org/prettier-config": "^1.0.0",
        },
        prettier: "@org/prettier-config",
      }),
    );
    await repository.git([
      "add",
      "--",
      "package.json",
      "packages/app/package.json",
    ]);
    await mkdir(
      join(repository.root, "node_modules", "@org", "prettier-config"),
      { recursive: true },
    );
    await writeFile(
      join(
        repository.root,
        "node_modules",
        "@org",
        "prettier-config",
        "package.json",
      ),
      '{"name":"@org/prettier-config","version":"1.0.0","type":"module","main":"index.mjs"}',
    );
    await writeFile(
      join(
        repository.root,
        "node_modules",
        "@org",
        "prettier-config",
        "index.mjs",
      ),
      "export default { printWidth: 110, semi: false };\n",
    );
    await cp(
      join(packageRoot(), "node_modules", "prettier"),
      join(repository.root, "node_modules", "prettier"),
      { recursive: true },
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"singleQuote": true');
    expect(config).toContain('"packages/app/**"');
    expect(config).toContain('"printWidth": 110');
    expect(config).toContain('"semi": false');
  });

  it("evaluates a package.yaml shared configuration through the installed dependency", async () => {
    const repository = await createGitRepository("zedbee-init-shared-eval-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0","@org/prettier-config":"^1.0.0"}}',
    );
    await repository.write(
      "package.yaml",
      "prettier: '@org/prettier-config'\n",
    );
    await repository.git(["add", "--", "package.json", "package.yaml"]);
    await mkdir(
      join(repository.root, "node_modules", "@org", "prettier-config"),
      {
        recursive: true,
      },
    );
    await writeFile(
      join(
        repository.root,
        "node_modules",
        "@org",
        "prettier-config",
        "package.json",
      ),
      '{"name":"@org/prettier-config","version":"1.0.0","type":"module","main":"index.mjs"}',
    );
    await writeFile(
      join(
        repository.root,
        "node_modules",
        "@org",
        "prettier-config",
        "index.mjs",
      ),
      "export default { printWidth: 120, semi: false };\n",
    );
    await cp(
      join(packageRoot(), "node_modules", "prettier"),
      join(repository.root, "node_modules", "prettier"),
      { recursive: true },
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"printWidth": 120');
    expect(config).toContain('"semi": false');
  });

  it("keeps a nested package.yaml shared configuration in its directory scope", async () => {
    const repository = await createGitRepository(
      "zedbee-init-nested-package-yaml-",
    );
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0","@org/prettier-config":"^1.0.0"}}',
    );
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    await repository.write(
      "src/package.yaml",
      "prettier: '@org/prettier-config'\n",
    );
    await repository.git([
      "add",
      "--",
      "package.json",
      ".prettierrc.json",
      "src/package.yaml",
    ]);
    await mkdir(
      join(repository.root, "node_modules", "@org", "prettier-config"),
      { recursive: true },
    );
    await writeFile(
      join(
        repository.root,
        "node_modules",
        "@org",
        "prettier-config",
        "package.json",
      ),
      '{"name":"@org/prettier-config","version":"1.0.0","type":"module","main":"index.mjs"}',
    );
    await writeFile(
      join(
        repository.root,
        "node_modules",
        "@org",
        "prettier-config",
        "index.mjs",
      ),
      "export default { semi: false, tabWidth: 3 };\n",
    );
    await cp(
      join(packageRoot(), "node_modules", "prettier"),
      join(repository.root, "node_modules", "prettier"),
      { recursive: true },
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode, io.stderr.join("")).toBe(0);
    const generated = parseJsonc(
      await readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ) as {
      checks: { formatting: { settings: Record<string, unknown> } };
      overrides: readonly {
        files: readonly string[];
        checks: { formatting: { settings: Record<string, unknown> } };
      }[];
    };
    expect(generated.checks.formatting.settings).toMatchObject({
      singleQuote: true,
    });
    const nested = generated.overrides.find((entry) =>
      entry.files.includes("src/**"),
    );
    expect(nested?.checks.formatting.settings).toMatchObject({
      semi: false,
      tabWidth: 3,
    });
  });
});

describe("consented copy native fidelity", () => {
  it.each(["prettier", "prettier-3-0-3"])(
    "rebuilds inherited EditorConfig scopes after evaluating %s",
    async (moduleName) => {
      const repository = await createGitRepository(
        "zedbee-copy-editor-evaluated-",
      );
      await repository.write(
        "package.json",
        JSON.stringify({
          name: "app",
          devDependencies: { prettier: "^3.0.0" },
        }),
      );
      await mkdir(join(repository.root, "node_modules"), { recursive: true });
      await cp(
        join(packageRoot(), "node_modules", moduleName),
        join(repository.root, "node_modules/prettier"),
        { recursive: true },
      );
      await repository.write(
        "prettier.config.mjs",
        'export default { singleQuote: true, semi: false, overrides: [{ files: "*.js", excludeFiles: "src/*.js", options: { tabWidth: 6 } }, { files: "!*.ts", options: { useTabs: true } }, { files: ["*.js", "src/**/*.ts"], excludeFiles: "a.js", options: { bracketSpacing: false } }] };',
      );
      await repository.write(
        "sub/.editorconfig",
        "[*]\nmax_line_length = 120\n",
      );
      await repository.write("sub/reset/.prettierrc.json", '{"tabWidth":4}');
      await repository.write(
        "sub/reset/deep/.editorconfig",
        "[*]\nmax_line_length = 90\n",
      );
      const io = terminal(false);
      const result = await executeInitCommand(
        {
          cwd: repository.root,
          profile: "recommended",
          hook: "none",
          formatting: "copy",
          trustProjectPrettier: true,
          yes: true,
          format: "json",
          color: false,
          animations: false,
        },
        io,
        dependencies(repository.root),
      );
      expect(result, io.stderr.join("")).toBe(0);
      const saved = resolveConfig(
        configFileSchema.parse(
          parseJsonc(
            await readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
          ),
        ),
      );
      const policy = createFilePolicyResolver(saved, {
        files: new Map(),
        isEmpty: true,
        containsAddedLine: () => false,
      });
      const native = (await import(moduleName)) as typeof import("prettier");
      for (const file of [
        "value.ts",
        "sub/value.ts",
        "sub/src/a.js",
        "sub/reset/a.ts",
        "sub/reset/deep/a.ts",
      ]) {
        const expected = await native.resolveConfig(
          join(repository.root, file),
          { editorconfig: true },
        );
        const actual = policy("formatting", file, "target").settings;
        expect(actual, file).toMatchObject({
          singleQuote: expected?.singleQuote ?? false,
          semi: expected?.semi ?? true,
          printWidth: expected?.printWidth ?? 80,
          tabWidth: expected?.tabWidth ?? 2,
          useTabs: expected?.useTabs ?? false,
          bracketSpacing: expected?.bracketSpacing ?? true,
        });
      }
    },
  );

  it.each(
    [
      ".prettierrc.json",
      ".prettierrc.yaml",
      ".prettierrc.json5",
      ".prettierrc",
      ".prettierrc.yml",
    ].flatMap((configPath) =>
      ["prettier", "prettier-3-0-3"].map((moduleName) => ({
        configPath,
        moduleName,
      })),
    ),
  )(
    "consents to shared references from $configPath using $moduleName",
    async ({ configPath, moduleName }) => {
      const repository = await createGitRepository("zedbee-copy-data-shared-");
      await repository.write(
        "package.json",
        JSON.stringify({
          name: "app",
          devDependencies: {
            prettier: "^3.0.0",
            "prettier-config-fixture": "1.0.0",
          },
        }),
      );
      await mkdir(join(repository.root, "node_modules"), { recursive: true });
      await cp(
        join(packageRoot(), "node_modules", moduleName),
        join(repository.root, "node_modules/prettier"),
        { recursive: true },
      );
      await repository.write(
        "node_modules/prettier-config-fixture/package.json",
        '{"name":"prettier-config-fixture","version":"1.0.0","main":"index.json"}',
      );
      await repository.write(
        "node_modules/prettier-config-fixture/index.json",
        '{"singleQuote":true,"semi":false}',
      );
      await repository.write(configPath, '"prettier-config-fixture"');
      const options = {
        cwd: repository.root,
        profile: "recommended" as const,
        hook: "none" as const,
        formatting: "copy" as const,
        yes: true,
        format: "json" as const,
        color: false,
        animations: false,
      };
      const untrusted = terminal(false);
      expect(
        await executeInitCommand(
          options,
          untrusted,
          dependencies(repository.root),
        ),
      ).toBe(2);
      const io = terminal(false);
      expect(
        await executeInitCommand(
          { ...options, trustProjectPrettier: true },
          io,
          dependencies(repository.root),
        ),
        io.stderr.join(""),
      ).toBe(0);
      const saved = resolveConfig(
        configFileSchema.parse(
          parseJsonc(
            await readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
          ),
        ),
      );
      const policy = createFilePolicyResolver(saved, {
        files: new Map(),
        isEmpty: true,
        containsAddedLine: () => false,
      });
      expect(policy("formatting", "value.ts", "target").settings).toMatchObject(
        {
          singleQuote: true,
          semi: false,
        },
      );
    },
  );
});
