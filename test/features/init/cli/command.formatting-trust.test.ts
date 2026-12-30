import { rename, readFile } from "node:fs/promises";
import {
  canonicalCheckoutRoot,
  projectPrettierTrustKey,
  requireProjectPrettierTrust,
  persistProjectPrettierTrust,
} from "../../../../src/features/formatting/data/project-trust.js";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { terminal, dependencies } from "./command-fixture.js";

describe("executeInitCommand", () => {
  it("refuses non-interactive project formatting without explicit trust", async () => {
    const repository = await createGitRepository("zedbee-init-project-trust-");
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
        formatting: "project",
        yes: true,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(2);
    expect(io.stderr.join("")).toMatch(/trust/u);
    await expect(
      readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

  it("does not treat a tracked trust field as consent", async () => {
    const repository = await createGitRepository("zedbee-init-tracked-trust-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write(
      ".zedbeerc.jsonc",
      '{\n  "schemaVersion": 2,\n  "projectPrettierTrust": true\n}\n',
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "project",
        yes: true,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      dependencies(repository.root),
    );

    expect(exitCode).toBe(2);
    expect(io.stderr.join("")).toMatch(/trust/u);
  });

  it("applies project formatting and persists local consent with --trust prettier", async () => {
    const repository = await createGitRepository("zedbee-init-project-apply-");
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
        formatting: "project",
        trustProjectPrettier: true,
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
    expect(config).toContain('"engine": "project"');
    expect(config).not.toMatch(/trustProjectPrettier/u);
    const stored = await repository.git([
      "config",
      "--local",
      "--get-regexp",
      "allowed",
    ]);
    expect(stored.stdout).toContain("v1");
  });

  it.each([undefined, "project"] as const)(
    "honors saved trust in interactive setup (formatting=%s)",
    async (formatting) => {
      const repository = await createGitRepository();
      await repository.write(
        "package.json",
        '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
      );
      await persistProjectPrettierTrust(repository.root, ".");
      const deps = dependencies(repository.root);
      let prompted = false;
      deps.confirm = async (
        _proposal,
        options,
        { proposalForSelection: select },
      ) => {
        prompted = true;
        expect(options.projectPrettierTrustStored).toBe(true);
        const selected = select({
          profile: "recommended",
          osvUnavailable: "block",
          hook: "none",
          formatting: "project",
        });
        expect(selected.projectPrettierTrustConfirmed).toBe(true);
        expect(
          select({
            profile: "recommended",
            osvUnavailable: "block",
            hook: "none",
            formatting: "project",
            projectTrust: false,
          }).projectPrettierTrustConfirmed,
        ).not.toBe(true);
        return selected;
      };
      const io = terminal(true);
      expect(
        await executeInitCommand(
          {
            cwd: repository.root,
            profile: "recommended",
            hook: "none",
            ...(formatting ? { formatting } : {}),
            yes: false,
            format: "text",
            color: false,
            animations: false,
          },
          io,
          deps,
        ),
        io.stderr.join(""),
      ).toBe(0);
      expect(prompted).toBe(true);
    },
  );

  it("preserves an existing explicit project choice on repeat init", async () => {
    const repository = await createGitRepository("zedbee-init-repeat-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    const first = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "project",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      terminal(false),
      dependencies(repository.root),
    );
    expect(first).toBe(0);

    const io = terminal(false);
    const second = await executeInitCommand(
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

    expect(second).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({
      proposal: {
        formatting: "project",
        formattingDetection: [
          expect.objectContaining({
            projectRoot: ".",
            status: "missing",
            configPaths: [".prettierrc.json"],
          }),
        ],
      },
    });
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"engine": "project"');
  });

  it("revokes local consent when init switches the project to managed", async () => {
    const repository = await createGitRepository("zedbee-init-revoke-");
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write(".prettierrc.json", '{"singleQuote":true}');
    await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "project",
        trustProjectPrettier: true,
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      terminal(false),
      dependencies(repository.root),
    );
    const granted = await repository.git([
      "config",
      "--local",
      "--get-regexp",
      "allowed",
    ]);
    expect(granted.stdout).toContain("v1");

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "managed",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      terminal(false),
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    const revoked = await repository.git([
      "config",
      "--local",
      "--get-regexp",
      "allowed",
    ]);
    expect(revoked.exitCode).toBe(1);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"engine": "managed"');
  });

  it("preserves an explicit formatting-off choice on repeat init", async () => {
    const repository = await createGitRepository("zedbee-init-repeat-off-");
    await repository.write("package.json", '{"name":"fixture"}');
    const first = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "off",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      terminal(false),
      dependencies(repository.root),
    );
    expect(first).toBe(0);

    const io = terminal(false);
    const second = await executeInitCommand(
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

    expect(second).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({
      proposal: { formatting: "off" },
    });
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toContain('"formatting": "off"');
  });

  it("enables and trusts every discovered project with file-scoped engine overrides", async () => {
    const repository = await createGitRepository("zedbee-init-multiproject-");
    await repository.write(
      "package.json",
      '{"name":"root","private":true,"workspaces":["web","app"]}',
    );
    await repository.write(
      "web/package.json",
      '{"name":"web","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write("web/.prettierrc.json", '{"singleQuote":true}');
    await repository.write(
      "app/package.json",
      '{"name":"app","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write("app/.prettierrc.json", '{"printWidth":100}');
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "none",
        formatting: "project",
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
    // Only the root keeps managed defaults; each project gets a scoped engine.
    expect(config).toContain('"engine": "managed"');
    expect(config).toContain('"web/**"');
    expect(config).toContain('"app/**"');
    expect(config).toContain('"generated": "prettier-engine"');
    const grants = await repository.git([
      "config",
      "--local",
      "--get-regexp",
      "allowed",
    ]);
    expect(grants.stdout.match(/v1/gu)).toHaveLength(2);
  });

  it("revokes every project grant and removes engine overrides on managed", async () => {
    const repository = await createGitRepository("zedbee-init-multi-revoke-");
    await repository.write(
      "package.json",
      '{"name":"root","private":true,"workspaces":["web","app"]}',
    );
    await repository.write(
      "web/package.json",
      '{"name":"web","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write("web/.prettierrc.json", '{"singleQuote":true}');
    await repository.write(
      "app/package.json",
      '{"name":"app","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.write("app/.prettierrc.json", '{"printWidth":100}');
    const base = {
      cwd: repository.root,
      profile: "recommended" as const,
      hook: "none" as const,
      yes: true,
      format: "json" as const,
      color: false,
      animations: false,
    };
    await executeInitCommand(
      { ...base, formatting: "project" as const, trustProjectPrettier: true },
      terminal(false),
      dependencies(repository.root),
    );

    const exitCode = await executeInitCommand(
      { ...base, formatting: "managed" as const },
      terminal(false),
      dependencies(repository.root),
    );

    expect(exitCode).toBe(0);
    const revoked = await repository.git([
      "config",
      "--local",
      "--get-regexp",
      "allowed",
    ]);
    expect(revoked.exitCode).toBe(1);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(JSON.parse(config).overrides).toEqual([
      {
        files: ["**"],
        excludeFiles: ["app/**", "web/**"],
        checks: { formatting: "off" },
        generated: "prettier-scope",
      },
    ]);
    expect(config).not.toContain("prettier-engine");
  });
});

it.each(["managed", "off"] as const)(
  "%s setup revokes legacy consent from an unavailable worktree",
  async (formatting) => {
    const repository = await createGitRepository();
    await repository.write(
      "package.json",
      '{"name":"fixture","devDependencies":{"prettier":"^3.0.0"}}',
    );
    await repository.commitAll("fixture");
    const sibling = join(repository.root, "sibling");
    const absent = join(repository.root, "absent");
    expect(
      (await repository.git(["worktree", "add", "--detach", sibling, "HEAD"]))
        .exitCode,
    ).toBe(0);
    const key = projectPrettierTrustKey(
      await canonicalCheckoutRoot(sibling),
      ".",
    );
    await repository.git(["config", "--local", key, "v1"]);
    await rename(sibling, absent);
    const io = terminal(false);
    expect(
      await executeInitCommand(
        {
          cwd: repository.root,
          profile: "recommended",
          hook: "none",
          formatting,
          yes: true,
          format: "json",
          color: false,
          animations: false,
        },
        io,
        dependencies(repository.root),
      ),
      io.stderr.join(""),
    ).toBe(0);
    await rename(absent, sibling);
    await expect(
      requireProjectPrettierTrust(sibling, ".", false),
    ).rejects.toMatchObject({ code: "PROJECT_PRETTIER_TRUST_REQUIRED" });
  },
);
