import type { CheckId } from "../../../../src/core/catalog/check-ids.js";
import { cp, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { packageRoot, terminal, dependencies } from "./command-fixture.js";

describe("executeInitCommand", () => {
  it("copies detected settings non-interactively", async () => {
    const repository = await createGitRepository("zedbee-init-copy-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      ".prettierrc.json",
      '{"printWidth":100,"trailingComma":"es5"}',
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"printWidth": 100');
    expect(config).toContain('"trailingComma": "es5"');
  });

  it("preserves formatting timing when copying detected settings", async () => {
    const repository = await createGitRepository("zedbee-init-copy-timing-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"checks":{"formatting":{"severity":"warn","when":"always"}}}',
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"when": "always"');
  });

  it("refuses a non-interactive copy with unresolved limitations", async () => {
    const repository = await createGitRepository("zedbee-init-copy-limits-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      ".prettierrc.json",
      '{"printWidth":100,"plugins":["some-plugin"]}',
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        yes: true,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(2);
    expect(io.stderr.join("")).toContain(
      "\n- Configured Prettier plugins cannot be copied into managed settings.\n",
    );
    await expect(
      readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

  it("replaces imported overrides on repeat copies instead of duplicating them", async () => {
    const repository = await createGitRepository("zedbee-init-copy-repeat-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      ".prettierrc.json",
      '{"printWidth":100,"overrides":[{"files":"*.md","options":{"printWidth":80}}]}',
    );
    const baseOptions = {
      cwd: repository.root,
      profile: "recommended" as const,
      hook: "none" as const,
      formatting: "copy" as const,
      yes: true,
      format: "json" as const,
      color: false,
      animations: false,
    };
    await executeInitCommand(
      baseOptions,
      terminal(false),
      dependencies(repository.root),
    );
    const first = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );

    await executeInitCommand(
      baseOptions,
      terminal(false),
      dependencies(repository.root),
    );
    const second = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );

    expect(second).toBe(first);
    expect(second.match(/packages\/web\*\*/gu)?.length ?? 0).toBe(0);
    expect(second).toContain('"**/*.md"');
  });

  it("reports a detected setup on default non-interactive init without importing it", async () => {
    const repository = await createGitRepository("zedbee-init-detect-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({
      proposal: {
        formatting: "managed",
        formattingDetection: [
          {
            projectRoot: ".",
            status: "missing",
            executableConfig: false,
            configPaths: [".prettierrc.json"],
          },
        ],
      },
    });
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).not.toContain("singleQuote");
  });

  it("keeps the executable configuration as a copy limitation without consent", async () => {
    const repository = await createGitRepository("zedbee-init-copy-exec-no-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write(
      "prettier.config.mjs",
      "export default { singleQuote: true };\n",
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        yes: true,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(2);
    await expect(
      readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

  it("preserves hand-authored overrides while replacing generated entries", async () => {
    const repository = await createGitRepository("zedbee-init-ownership-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      ".prettierrc.json",
      '{"printWidth":100,"trailingComma":"es5","overrides":[{"files":"*.md","options":{"printWidth":80}}]}',
    );
    await repository.write(
      ".zedbeerc.jsonc",
      JSON.stringify(
        {
          schemaVersion: 2,
          profile: "recommended",
          overrides: [
            {
              files: ["src/**"],
              checks: { formatting: { settings: { printWidth: 90 } } },
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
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
    expect(config).toContain('"src/**"');
    expect(config.match(/"src\/\*\*"/gu)).toHaveLength(1);
    expect(config).toContain('"generated": "prettier-copy"');
    expect(config).toContain('"**/*.md"');
  });

  it("restores Zedbee defaults by removing copied settings and generated overrides only", async () => {
    const repository = await createGitRepository("zedbee-init-managed-reset-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      ".prettierrc.json",
      '{"printWidth":100,"trailingComma":"es5"}',
    );
    await repository.write(
      ".zedbeerc.jsonc",
      JSON.stringify(
        {
          schemaVersion: 2,
          profile: "recommended",
          overrides: [
            {
              files: ["src/**"],
              checks: { formatting: { settings: { printWidth: 90 } } },
            },
          ],
        },
        null,
        2,
      ) + "\n",
    );
    const copy = {
      cwd: repository.root,
      profile: "recommended" as const,
      hook: "none" as const,
      yes: true,
      format: "json" as const,
      color: false,
      animations: false,
    };
    await executeInitCommand(
      { ...copy, formatting: "copy" as const },
      terminal(false),
      dependencies(repository.root),
    );
    const copied = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(copied).toContain('"trailingComma": "es5"');

    const exitCode = await executeInitCommand(
      { ...copy, formatting: "managed" as const },
      terminal(false),
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"engine": "managed"');
    // Copied settings are gone; the hand-authored override survives untouched.
    expect(config).not.toContain('"trailingComma"');
    expect(config).toContain('"src/**"');
    expect(config).not.toContain('"generated"');
  });

  it("reports a shared-config specifier in detection without evaluating it", async () => {
    const repository = await createGitRepository("zedbee-init-shared-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"},"prettier":"@org/prettier-config"}',
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({
      proposal: {
        formattingDetection: [
          {
            projectRoot: ".",
            executableConfig: true,
            sharedConfig: "@org/prettier-config",
          },
        ],
      },
    });
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).not.toContain("printWidth");
  });

  it("copies override exclusions without limitations", async () => {
    const repository = await createGitRepository("zedbee-init-copy-exclude-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      ".prettierrc.json",
      '{"printWidth":100,"overrides":[{"files":"*.md","excludeFiles":"*.draft.md","options":{"printWidth":80}}]}',
    );
    const io = terminal(true);
    const deps = dependencies(repository.root);
    deps.confirm = async (proposal) => {
      expect(proposal.formattingImport?.limitations).toEqual([]);
      return proposal;
    };

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "copy",
        yes: false,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      deps,
    );

    expect(exitCode).toBe(0);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"**/*.md"');
    expect(config).toContain('"excludeFiles"');
    expect(config).toContain('"**/*.draft.md"');
    expect(config).not.toContain("!*.draft.md");
    expect(config).toContain('"printWidth": 100');
  });
});

async function copySettings(
  root: string,
  extra: { checks?: readonly CheckId[] } = {},
): Promise<string> {
  const exitCode = await executeInitCommand(
    {
      cwd: root,
      profile: "recommended",
      hook: "none",
      formatting: "copy",
      yes: true,
      format: "json",
      color: false,
      animations: false,
      ...extra,
    },
    terminal(false),
    dependencies(root),
  );
  expect(exitCode).toBe(0);
  return readFile(join(root, ".zedbeerc.jsonc"), "utf8");
}

it("copies ignore files the first time, not only on a repeat", async () => {
  const repository = await createGitRepository("zedbee-copy-first-");
  await repository.write("package.json", '{"name":"fixture"}');
  await repository.write(".prettierrc.json", '{"singleQuote":true}');
  await repository.write(".prettierignore", "generated/\n");
  const first = await copySettings(repository.root);
  expect(JSON.parse(first)).toMatchObject({
    exclusions: [{ files: ["generated/", ""], checks: ["formatting"] }],
  });
  expect(JSON.parse(await copySettings(repository.root))).toEqual(
    JSON.parse(first),
  );
});

it.each([false, true])(
  "keeps an unselected formatting check off (existing config: %s)",
  async (existing) => {
    const repository = await createGitRepository("zedbee-copy-off-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    if (existing) await repository.write(".zedbeerc.jsonc", "{}\n");
    const config = await copySettings(repository.root, { checks: ["lint"] });
    expect(JSON.parse(config)).toMatchObject({
      checks: {
        lint: "error",
        formatting: { severity: "off", settings: { singleQuote: true } },
      },
    });
  },
);

it("refreshes copied exclusions on repeat init and preserves user exclusions", async () => {
  const repository = await createGitRepository("zedbee-copy-ignore-");
  await repository.write("package.json", '{"name":"fixture"}');
  await repository.write(
    ".prettierrc.json",
    JSON.stringify({
      overrides: [
        {
          files: "*.ts",
          excludeFiles: "old.ts",
          options: { singleQuote: true },
        },
      ],
    }),
  );
  await repository.write(".prettierignore", "skip*.ts\n!skip-keep.ts\n");
  await repository.write(
    ".zedbeerc.jsonc",
    JSON.stringify({
      schemaVersion: 2,
      exclusions: [
        { files: ["vendor/**"], checks: ["lint"], reason: "Vendor code" },
      ],
    }),
  );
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
  expect(
    await executeInitCommand(
      options,
      terminal(false),
      dependencies(repository.root),
    ),
  ).toBe(0);
  await repository.write(
    ".prettierrc.json",
    JSON.stringify({
      overrides: [
        {
          files: "*.ts",
          excludeFiles: "new.ts",
          options: { singleQuote: true },
        },
      ],
    }),
  );
  await repository.write(".prettierignore", "other*.ts\n");
  expect(
    await executeInitCommand(
      options,
      terminal(false),
      dependencies(repository.root),
    ),
  ).toBe(0);
  const text = await readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8");
  expect(text).toContain("**/new.ts");
  expect(text).not.toContain("**/old.ts");
  expect(text).toContain("other*.ts");
  expect(text).not.toContain("skip*.ts");
  expect(text).toContain("Vendor code");
  expect(
    await executeInitCommand(
      { ...options, formatting: "managed" },
      terminal(false),
      dependencies(repository.root),
    ),
  ).toBe(0);
  const reset = await readFile(
    join(repository.root, ".zedbeerc.jsonc"),
    "utf8",
  );
  expect(reset).not.toContain("other*.ts");
  expect(reset).toContain("Vendor code");
});

it.each([".prettierrc.json", "prettier.config.mjs"])(
  "does not write a noninteractive copy with unsupported override exclusions from %s",
  async (configPath) => {
    const repository = await createGitRepository(
      "zedbee-copy-exclusions-limitation-",
    );
    await repository.write(
      "package.json",
      JSON.stringify({ name: "app", devDependencies: { prettier: "^3.0.0" } }),
    );
    await mkdir(join(repository.root, "node_modules"), { recursive: true });
    await cp(
      join(packageRoot(), "node_modules/prettier"),
      join(repository.root, "node_modules/prettier"),
      { recursive: true },
    );
    const config = JSON.stringify({
      overrides: [
        {
          files: "**/*.ts",
          excludeFiles: "!a.ts",
          options: { singleQuote: true },
        },
      ],
    });
    await repository.write(
      configPath,
      configPath.endsWith(".mjs") ? `export default ${config};` : config,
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
    expect(result).toBe(2);
    expect(io.stderr.join("")).toMatch(/unresolved limitations/);
    await expect(
      readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  },
);
