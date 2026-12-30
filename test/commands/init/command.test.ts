import { TRACKED_HUSKY_STAGING_COMMANDS } from "../../../src/hooks/install.js";
import type { CommandIO } from "../../../src/commands/shared/command-io.js";
import { format } from "prettier";
import { resolveHookCommand } from "../../../src/hooks/command.js";
import { TRACKED_HOOK_NAMES } from "../../../src/hooks/install.js";
import { installTrackedHooks } from "../../../src/setup/tracked-hooks.js";
import {
  rename,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import {
  canonicalCheckoutRoot,
  projectPrettierTrustKey,
  requireProjectPrettierTrust,
  persistProjectPrettierTrust,
} from "../../../src/checks/prettier/project-trust.js";
import { createFilePolicyResolver } from "../../../src/configuration/file-policy.js";
import { configFileSchema } from "../../../src/configuration/schema.js";
import { resolveConfig } from "../../../src/configuration/profiles.js";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse as parseJsonc } from "jsonc-parser";
import { executeInitCommand } from "../../../src/commands/init/command.js";
import type { InitCommandDependencies } from "../../../src/commands/init/run.js";
import { TelemetryStore } from "../../../src/telemetry/state.js";
import { applyInitProposal } from "../../../src/setup/apply-proposal.js";
import { createInitProposal } from "../../../src/setup/proposal.js";
import { initFileChange } from "../../../src/shared/file-change.js";
import type { InitProposal } from "../../../src/setup/types.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";
import { createGitRepository } from "../../helpers/git-repository.js";

function packageRoot(): string {
  return fileURLToPath(new URL("../../..", import.meta.url));
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.allSettled(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

function terminal(
  tty = false,
): CommandIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdinIsTTY: tty,
    stdoutIsTTY: tty,
    width: 80,
    env: {},
    stdout,
    stderr,
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-init-command-"));
  roots.push(root);
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({
      name: "fixture",
      dependencies: { typescript: "6.0.0" },
    })}\n`,
  );
  await writeFile(join(root, "index.ts"), "export const value: number = 1;\n");
  return root;
}

function dependencies(root: string): InitCommandDependencies {
  return {
    resolveHookCommand: async () =>
      "npx --no-install zedbee scan --hook-invocation",
    resolveRepositoryRoot: async () => root,
    inspect: inspectRepository,
    confirm: async () => false,
  };
}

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
  it.each(["disable", "enable", "cancel", "environment", "failure"] as const)(
    "persists setup usage tracking only after apply: %s",
    async (mode) => {
      const repository = await createGitRepository("zedbee-init-telemetry-");
      await repository.write("package.json", '{"name":"fixture"}');
      const stateRoot = await mkdtemp(
        join(tmpdir(), "zedbee-init-preference-"),
      );
      roots.push(stateRoot);
      const store = new TelemetryStore(join(stateRoot, "state"));
      if (mode === "enable") store.setEnabled(false);
      const deps = dependencies(repository.root);
      deps.readTelemetryPreference = () => store.read()?.enabled !== false;
      deps.saveTelemetryPreference = (_env, enabled) =>
        store.setEnabled(enabled);
      deps.confirm = async (proposal) => {
        expect(proposal.telemetryEnabled).toBe(
          mode !== "enable" && mode !== "environment",
        );
        expect(store.read()?.enabled).toBe(
          mode === "enable" ? false : undefined,
        );
        if (mode === "cancel") return false;
        if (mode === "failure")
          await repository.write(".zedbeerc.jsonc", "changed after preview");
        return { ...proposal, telemetryEnabled: mode === "enable" };
      };
      const io = terminal(true);
      if (mode === "environment") io.env.ZEDBEE_TELEMETRY_DISABLED = "1";
      const result = await executeInitCommand(
        {
          cwd: repository.root,
          profile: "fast",
          hook: "none",
          yes: false,
          format: "text",
          color: false,
          animations: false,
        },
        io,
        deps,
      );
      expect(result).toBe(mode === "failure" ? 2 : 0);
      expect(store.read()?.enabled).toBe(
        mode === "enable" ? true : mode === "disable" ? false : undefined,
      );
      if (mode === "disable") expect(store.pending()).toEqual([]);
    },
  );

  it("requires independent ESLint execution consent and defaults diagnostic messages to redacted", async () => {
    const repository = await createGitRepository("zedbee-init-project-eslint-");
    await repository.write("package.json", '{"name":"fixture"}');
    const common = {
      cwd: repository.root,
      profile: "recommended" as const,
      hook: "none" as const,
      eslintEngine: "project" as const,
      yes: true,
      format: "json" as const,
      color: false,
      animations: false,
    };
    const denied = terminal();
    expect(
      await executeInitCommand(common, denied, dependencies(repository.root)),
    ).toBe(2);
    expect(denied.stderr.join("")).toMatch(/--trust eslint/u);
    const allowed = terminal();
    expect(
      await executeInitCommand(
        { ...common, trustProjectEslint: true },
        allowed,
        dependencies(repository.root),
      ),
    ).toBe(0);
    const result = JSON.parse(allowed.stdout.join(""));
    expect(result.proposal.eslintEngine).toBe("project");
    expect(result.proposal.projectEslintMessages).toBe("redacted");
  });

  it.each([
    ["auto", "raw"],
    ["tracked", "husky"],
    ["none", "none"],
  ] as const)(
    "applies --hook %s --yes without questions",
    async (hook, resolved) => {
      const repository = await createGitRepository(
        "zedbee-init-noninteractive-",
      );
      await repository.write("package.json", '{"name":"fixture"}');
      const deps = dependencies(repository.root);
      deps.confirm = async () => {
        throw new Error("must not prompt");
      };
      const io = terminal(true);
      expect(
        await executeInitCommand(
          {
            cwd: repository.root,
            profile: "recommended",
            hook,
            yes: true,
            format: "json",
            color: false,
            animations: false,
          },
          io,
          deps,
        ),
      ).toBe(0);
      const output = JSON.parse(io.stdout.join(""));
      expect(output.applied).toBe(true);
      expect(output.proposal.hook).toBe(resolved);
    },
  );
  it("offers new tracked/local alternatives interactively and honors choosing no hook", async () => {
    const repository = await createGitRepository("zedbee-init-choices-");
    await repository.write("package.json", '{"name":"fixture"}');
    const io = terminal(true);
    const deps = dependencies(repository.root);
    deps.confirm = async (
      proposal,
      _options,
      { proposalForSelection: select },
    ) => {
      expect(proposal.hookSelection).toBe("tracked");
      expect(proposal.hookChoices).toEqual([
        "none",
        "tracked",
        "repository",
        "raw",
      ]);
      const local = select({
        profile: "recommended",
        osvUnavailable: "block",
        hook: "raw",
      });
      expect(
        local.files.some(
          (file) => file.relativePath === ".git/hooks/pre-commit",
        ),
      ).toBe(true);
      return select({
        profile: "recommended",
        osvUnavailable: "block",
        hook: "none",
      });
    };
    const code = await executeInitCommand(
      {
        cwd: repository.root,
        profile: "recommended",
        hook: "auto",
        yes: false,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      deps,
    );
    expect(code).toBe(0);
    expect(
      (await repository.git(["config", "--get", "core.hooksPath"])).exitCode,
    ).toBe(1);
    await expect(repository.read(".git/hooks/pre-commit")).rejects.toThrow();
    expect(await repository.read(".zedbeerc.jsonc")).toContain("recommended");
  });

  it.each([
    ["primary", "auto", true, "tracked"],
    ["linked", "auto", true, "tracked"],
    ["primary", "husky", true, "husky"],
    ["primary", "auto", false, "tracked"],
    ["custom", "auto", true, "husky"],
    ["partial", "auto", true, "tracked"],
    ["shared", "auto", true, "husky"],
  ] as const)(
    "chooses %s checkout with %s and linked=%s",
    async (location, hook, linked, expected) => {
      const repository = await createGitRepository(
        "zedbee-init-husky-worktrees-",
      );
      await repository.write(
        "package.json",
        '{"name":"fixture","devDependencies":{"husky":"9.1.7"}}',
      );
      await repository.write(".husky/pre-commit", "#!/bin/sh\necho existing\n");
      await repository.commitAll("fixture");
      const sibling = await mkdtemp(join(tmpdir(), "zedbee-init-sibling-"));
      roots.push(sibling);
      if (linked) {
        expect(
          (
            await repository.git([
              "worktree",
              "add",
              "--detach",
              sibling,
              "HEAD",
            ])
          ).exitCode,
        ).toBe(0);
      }
      if (location === "custom") {
        await repository.write(
          ".husky/_/pre-commit",
          "#!/bin/sh\necho custom\n",
        );
      }
      if (location === "partial") {
        await mkdir(join(repository.root, ".husky/_"), { recursive: true });
        await cp(
          join(packageRoot(), "node_modules/husky/husky"),
          join(repository.root, ".husky/_/h"),
        );
        expect(
          (await repository.git(["add", "-f", ".husky/_/h"])).exitCode,
        ).toBe(0);
      }
      if (location === "shared") {
        expect(
          (
            await repository.git([
              "config",
              "core.hooksPath",
              join(repository.root, ".husky/_"),
            ])
          ).exitCode,
        ).toBe(0);
      }
      const root =
        location === "linked" || location === "shared"
          ? sibling
          : repository.root;
      const deps = dependencies(root);
      let actual: InitProposal | undefined;
      let ordinary: InitProposal | undefined;
      deps.confirm = async (
        proposal,
        _options,
        { proposalForSelection: select },
      ) => {
        actual = proposal;
        ordinary = select({ profile: "recommended", hook: "husky" });
        return false;
      };
      expect(
        await executeInitCommand(
          {
            cwd: root,
            profile: "recommended",
            hook,
            yes: false,
            format: "text",
            color: false,
            animations: false,
          },
          terminal(true),
          deps,
        ),
      ).toBe(0);
      expect(actual?.hookSelection).toBe(expected);
      if (location === "shared") {
        expect(ordinary?.hookActivation.message).toMatch(/main checkout/i);
      } else {
        expect(ordinary?.hookActivation.message).toMatch(
          /commits?.*without.*Swarm/i,
        );
        expect(ordinary?.hookActivation.message).toMatch(/normal Husky setup/i);
      }
    },
  );

  it.each(["ordinary", "tracked", "unattended"] as const)(
    "reports %s Husky setup instructions after applying",
    async (mode) => {
      const repository = await createGitRepository("zedbee-init-husky-result-");
      await repository.write(
        "package.json",
        '{"name":"fixture","devDependencies":{"husky":"9.1.7"}}',
      );
      await repository.write(".husky/pre-commit", "#!/bin/sh\necho existing\n");
      const io = terminal(mode !== "unattended");
      const deps = dependencies(repository.root);
      let selected: InitProposal | undefined;
      deps.confirm = async (
        _proposal,
        _options,
        { proposalForSelection: select },
      ) => {
        selected = select({
          profile: "recommended",
          hook: mode === "tracked" ? "tracked" : "husky",
        });
        return selected;
      };
      expect(
        await executeInitCommand(
          {
            cwd: repository.root,
            profile: "recommended",
            hook: "auto",
            yes: mode === "unattended",
            format: "text",
            color: false,
            animations: false,
          },
          io,
          deps,
        ),
      ).toBe(0);
      const output = io.stdout.join("");
      if (mode !== "ordinary") {
        expect(output).toContain("git add --chmod=+x");
        expect(output).toMatch(/stage the hook scripts/i);
        for (const command of TRACKED_HUSKY_STAGING_COMMANDS)
          expect(output).toContain(command);
      } else {
        expect(output).toMatch(/commits?.*without.*Swarm/i);
        expect(output).toMatch(/normal Husky setup/i);
      }
    },
  );

  it.each(["raw", "repository", "tracked"] as const)(
    "applies %s hook setup without staging",
    async (choice) => {
      const repo = await createGitRepository("zedbee-three-hook-choices-");
      await repo.write("package.json", '{"name":"fixture"}');
      const deps = dependencies(repo.root);
      deps.confirm = async (
        _proposal,
        _options,
        { proposalForSelection: select },
      ) => select({ profile: "recommended", hook: choice });
      const io = terminal(true);
      expect(
        await executeInitCommand(
          {
            cwd: repo.root,
            profile: "recommended",
            hook: "auto",
            yes: false,
            format: "text",
            color: false,
            animations: false,
          },
          io,
          deps,
        ),
      ).toBe(0);
      expect((await repo.git(["diff", "--cached", "--name-only"])).stdout).toBe(
        "",
      );
      if (choice === "raw") {
        expect(
          (await repo.git(["config", "--get", "core.hooksPath"])).exitCode,
        ).toBe(1);
        expect(await repo.read(".git/hooks/pre-commit")).toContain("zedbee");
      } else {
        expect(
          (await repo.git(["config", "--get", "core.hooksPath"])).stdout,
        ).toBe(".husky/_");
        expect(await repo.read(".husky/pre-commit")).toContain("zedbee");
        expect(await repo.read(".husky/_/pre-commit")).toContain("/h");
        if (choice === "repository") {
          expect(
            (await repo.git(["check-ignore", ".husky/_/pre-commit"])).exitCode,
          ).toBe(0);
          expect(io.stdout.join("")).not.toContain("git add --chmod=+x");
        } else expect(io.stdout.join("")).toContain("git add --chmod=+x");
        await repo.git(["add", "package.json"]);
        const commit = await repo.git(["commit", "-m", "must run hook"]);
        expect(commit.exitCode).not.toBe(0);
        expect(commit.stderr + commit.stdout).toMatch(/zedbee/i);
      }
    },
  );

  it.each([
    ["partial", "repository"],
    ["tracked", "repository"],
    ["partial", "husky"],
    ["tracked", "husky"],
  ] as const)(
    "%s Husky runtime preserves existing files and index with %s selected",
    async (policy, choice) => {
      const repo = await createGitRepository("zedbee-repository-husky-");
      await repo.write(
        "package.json",
        '{"name":"fixture","devDependencies":{"husky":"9.1.7"}}',
      );
      await repo.write(
        ".husky/pre-commit",
        "#!/bin/sh\necho existing-command\n",
      );
      await installTrackedHooks(repo.root);
      const paths =
        policy === "partial"
          ? [".husky/_/h"]
          : [
              ".husky/_/h",
              ...TRACKED_HOOK_NAMES.map((name) => `.husky/_/${name}`),
            ];
      expect((await repo.git(["add", "-f", "--", ...paths])).exitCode).toBe(0);
      const indexBefore = (await repo.git(["diff", "--cached", "--binary"]))
        .stdout;
      const dispatcherBefore = await repo.read(".husky/_/pre-commit");
      const deps = dependencies(repo.root);
      let proposed: InitProposal | undefined;
      deps.confirm = async (
        _proposal,
        _options,
        { proposalForSelection: select },
      ) => {
        proposed = select({ profile: "recommended", hook: choice });
        return proposed;
      };
      expect(
        await executeInitCommand(
          {
            cwd: repo.root,
            profile: "recommended",
            hook: "auto",
            yes: false,
            format: "text",
            color: false,
            animations: false,
          },
          terminal(true),
          deps,
        ),
      ).toBe(0);
      if (choice === "repository")
        expect(
          proposed?.files.some((file) =>
            file.relativePath.startsWith(".husky/_/"),
          ),
        ).toBe(false);
      expect((await repo.git(["diff", "--cached", "--binary"])).stdout).toBe(
        indexBefore,
      );
      expect(await repo.read(".husky/_/pre-commit")).toBe(dispatcherBefore);
      expect(await repo.read(".husky/pre-commit")).toContain(
        "echo existing-command",
      );
    },
  );

  it("keeps safe tracked setup available when repository-only setup cannot preserve indexed runtime", async () => {
    const repo = await createGitRepository("zedbee-indexed-husky-");
    await repo.write("package.json", '{"name":"fixture"}');
    await mkdir(join(repo.root, ".husky/_"), { recursive: true });
    await cp(
      join(packageRoot(), "node_modules/husky/husky"),
      join(repo.root, ".husky/_/h"),
    );
    expect((await repo.git(["add", "-f", ".husky/_/h"])).exitCode).toBe(0);
    const deps = dependencies(repo.root);
    let actual: InitProposal | undefined;
    deps.confirm = async (proposal) => {
      actual = proposal;
      return false;
    };
    expect(
      await executeInitCommand(
        {
          cwd: repo.root,
          profile: "recommended",
          hook: "auto",
          yes: false,
          format: "text",
          color: false,
          animations: false,
        },
        terminal(true),
        deps,
      ),
    ).toBe(0);
    expect(actual?.hookSelection).toBe("tracked");
    expect(actual?.hookChoices).toEqual(["none", "tracked", "raw"]);
  });

  it("reuses an existing manager without offering tracked/local alternatives", async () => {
    const repository = await createGitRepository("zedbee-init-existing-");
    await repository.write("package.json", '{"name":"fixture"}');
    await repository.write(
      "lefthook.yml",
      "pre-commit:\n  commands:\n    test:\n      run: npm test\n",
    );
    const io = terminal(true);
    const deps = dependencies(repository.root);
    deps.confirm = async (proposal) => {
      expect(proposal.hookChoices).toEqual(["none", "lefthook"]);
      return proposal;
    };
    expect(
      await executeInitCommand(
        {
          cwd: repository.root,
          profile: "recommended",
          hook: "auto",
          yes: false,
          format: "text",
          color: false,
          animations: false,
        },
        io,
        deps,
      ),
    ).toBe(0);
    expect(await repository.read("lefthook.yml")).toContain("npm test");
  });

  it("keeps Local and No available when tracked setup has no root manifest", async () => {
    const repository = await createGitRepository("zedbee-init-local-fallback-");
    const deps = dependencies(repository.root);
    deps.confirm = async (
      proposal,
      _options,
      { proposalForSelection: select },
    ) => {
      expect(proposal.hookChoices).toEqual(["none", "raw"]);
      expect(proposal.limitations.join(" ")).toContain(
        "Tracked setup is unavailable",
      );
      return select({
        profile: "recommended",
        osvUnavailable: "block",
        hook: "raw",
      });
    };
    expect(
      await executeInitCommand(
        {
          cwd: repository.root,
          profile: "recommended",
          hook: "auto",
          yes: false,
          format: "text",
          color: false,
          animations: false,
        },
        terminal(true),
        deps,
      ),
    ).toBe(0);
    expect(await repository.read(".git/hooks/pre-commit")).toContain(
      "zedbee scan",
    );
  });
  it("explains a known unsafe repository-inspection failure without exposing paths", async () => {
    const root = await fixture();
    const outside = await mkdtemp(join(tmpdir(), "zedbee-init-outside-"));
    roots.push(outside);
    const outsideFile = join(outside, "outside.ts");
    await writeFile(outsideFile, "private path details must not escape\n");
    await symlink(outsideFile, join(root, "escape.ts"));
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "recommended",
        hook: "none",
        yes: false,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      dependencies(root),
    );

    expect(exitCode).toBe(2);
    expect(io.stderr.join("")).toBe(
      [
        "Zedbee could not initialize this repository safely.",
        "Reason: Repository inspection found a symbolic link that leaves the repository.",
        "Remediation: Remove the external link or move it into a directory Zedbee ignores.",
        "",
      ].join("\n"),
    );
    expect(io.stderr.join("")).not.toContain(root);
    expect(io.stderr.join("")).not.toContain("private path details");
  });

  it("does not expose details from an unknown initialization failure", async () => {
    const root = await fixture();
    const io = terminal(false);
    const deps = dependencies(root);
    deps.inspect = async () => {
      throw new Error("private unknown failure details");
    };

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "recommended",
        hook: "none",
        yes: false,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      deps,
    );

    expect(exitCode).toBe(2);
    expect(io.stderr.join("")).toBe(
      "Zedbee could not initialize this repository safely.\n",
    );
    expect(io.stderr.join("")).not.toContain("private unknown failure");
  });

  it("prints a deterministic JSON proposal without writing when confirmation is absent", async () => {
    const root = await fixture();
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "recommended",
        hook: "none",
        yes: false,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(root),
    );

    expect(exitCode).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({
      applied: false,
      proposal: {
        profile: "recommended",
        hook: "none",
        recommendedChecks: expect.arrayContaining(["types"]),
      },
    });
    await expect(
      readFile(join(root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

  it("applies the exact proposal with --yes and reports only repository-relative paths", async () => {
    const root = await fixture();
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "fast",
        hook: "none",
        yes: true,
        format: "json",
        color: true,
        animations: true,
      },
      io,
      dependencies(root),
    );

    expect(exitCode).toBe(0);
    expect(await readFile(join(root, ".zedbeerc.jsonc"), "utf8")).toContain(
      '"profile": "fast"',
    );
    expect(await readFile(join(root, ".zedbeerc.jsonc"), "utf8")).toContain(
      '"agentGuidance"',
    );
    const output = io.stdout.join("");
    expect(output).not.toContain(root);
    expect(JSON.parse(output)).toMatchObject({
      applied: true,
      files: [".zedbeerc.jsonc"],
    });
  });

  it("uses the same proposal in interactive mode and honors NO_COLOR/no animations", async () => {
    const root = await fixture();
    const io = terminal(true);
    io.env.NO_COLOR = "1";
    const received: unknown[] = [];
    const deps = dependencies(root);
    deps.confirm = async (proposal, options, { proposalForSelection }) => {
      expect(options).not.toHaveProperty("terminalSize");
      const reviewed = proposalForSelection({
        profile: "thorough",
        checks: ["lint", "types"],
        osvUnavailable: "warn",
      });
      received.push({ proposal, options });
      expect(reviewed.profile).toBe("thorough");
      expect(reviewed.recommendedChecks).toEqual(["lint", "types"]);
      expect(reviewed.osvUnavailable).toBe("warn");
      expect(reviewed.files[0]?.diff).toContain('"formatting": "off"');
      return reviewed;
    };

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "recommended",
        hook: "none",
        yes: false,
        format: "text",
        color: true,
        animations: false,
      },
      io,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(received).toEqual([
      expect.objectContaining({
        options: { color: false, animations: false, width: 80 },
      }),
    ]);
    const written = await readFile(join(root, ".zedbeerc.jsonc"), "utf8");
    expect(written).toContain('"profile": "thorough"');
    expect(written).toContain('"lint": "error"');
    expect(written).toContain('"formatting": "off"');
    expect(io.stdout.join("")).toBe(
      "Zedbee initialized successfully\nCreated .zedbeerc.jsonc.\nStage .zedbeerc.jsonc and the other setup files before checking or committing; commit checks use staged configuration.\n",
    );
  });

  it("preserves a selected repository formatting scope on repeat setup", async () => {
    const root = await fixture();
    await mkdir(join(root, "web"));
    await writeFile(
      join(root, "web", "package.json"),
      '{"name":"web","prettier":{}}',
    );
    const options = {
      cwd: root,
      profile: "recommended" as const,
      hook: "none" as const,
      yes: true,
      format: "text" as const,
      color: false,
      animations: false,
    };
    expect(
      await executeInitCommand(
        { ...options, formattingScope: "repository" },
        terminal(),
        dependencies(root),
      ),
    ).toBe(0);
    expect(
      await executeInitCommand(options, terminal(), dependencies(root)),
    ).toBe(0);
    const config = await readFile(join(root, ".zedbeerc.jsonc"), "utf8");
    expect(parseJsonc(config).overrides ?? []).not.toContainEqual(
      expect.objectContaining({ generated: "prettier-scope" }),
    );
    expect(config).toBe(await format(config, { parser: "json" }));
  });

  it("reports a concise cancellation after an interactive decision", async () => {
    const root = await fixture();
    const io = terminal(true);
    const deps = dependencies(root);
    deps.confirm = async () => false;

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "recommended",
        hook: "none",
        yes: false,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(io.stdout.join("")).toBe("Zedbee initialization cancelled\n");
    await expect(
      readFile(join(root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

  it("reports manager configuration as pending activation without running project tooling", async () => {
    const root = await fixture();
    await writeFile(
      join(root, "lefthook.yml"),
      "pre-commit:\n  commands: {}\n",
    );
    const io = terminal(true);
    const deps = dependencies(root);
    deps.confirm = async (proposal) => proposal;

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "fast",
        hook: "lefthook",
        yes: false,
        format: "text",
        color: false,
        animations: false,
      },
      io,
      deps,
    );

    expect(exitCode).toBe(0);
    expect(io.stdout.join("")).toBe(
      [
        "Zedbee initialized successfully",
        "Created .zedbeerc.jsonc.",
        "Stage .zedbeerc.jsonc and the other setup files before checking or committing; commit checks use staged configuration.",
        "Next step: After reviewing the project tooling, run lefthook install to activate both configured hooks.",
        "",
      ].join("\n"),
    );
  });

  it("writes the non-interactive OSV outage choice and disclosure", async () => {
    const root = await fixture();
    await writeFile(
      join(root, "package-lock.json"),
      `${JSON.stringify({ lockfileVersion: 3, packages: {} })}\n`,
    );
    const io = terminal(false);

    const exitCode = await executeInitCommand(
      {
        cwd: root,
        profile: "thorough",
        hook: "none",
        osvUnavailable: "warn",
        yes: true,
        format: "json",
        color: false,
        animations: false,
      },
      io,
      dependencies(root),
    );

    expect(exitCode).toBe(0);
    expect(await readFile(join(root, ".zedbeerc.jsonc"), "utf8")).toContain(
      '"onUnavailable": "warn"',
    );
    expect(JSON.parse(io.stdout.join(""))).toMatchObject({
      proposal: {
        osvUnavailable: "warn",
        networkChecks: [
          {
            id: "vulnerabilities",
            onUnavailable: "warn",
          },
        ],
      },
    });
  });

  it("makes an interactive selection byte-equivalent to non-interactive --checks", async () => {
    const interactiveRoot = await fixture();
    const nonInteractiveRoot = await fixture();
    const interactive = terminal(true);
    const nonInteractive = terminal(false);
    const interactiveDependencies = dependencies(interactiveRoot);
    interactiveDependencies.confirm = async (
      _proposal,
      _options,
      { proposalForSelection },
    ) =>
      proposalForSelection({
        profile: "recommended",
        checks: ["lint", "types"],
        osvUnavailable: "block",
      });

    const baseOptions = {
      profile: "recommended" as const,
      hook: "none" as const,
      format: "text" as const,
      color: false,
      animations: false,
    };
    await executeInitCommand(
      {
        ...baseOptions,
        cwd: interactiveRoot,
        yes: false,
      },
      interactive,
      interactiveDependencies,
    );
    await executeInitCommand(
      {
        ...baseOptions,
        cwd: nonInteractiveRoot,
        checks: ["lint", "types"],
        yes: true,
      },
      nonInteractive,
      dependencies(nonInteractiveRoot),
    );

    expect(
      await readFile(join(interactiveRoot, ".zedbeerc.jsonc"), "utf8"),
    ).toBe(await readFile(join(nonInteractiveRoot, ".zedbeerc.jsonc"), "utf8"));
  });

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
    await expect(
      readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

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

  it("refuses an apply whose evaluated configuration changed after the preview", async () => {
    const repository = await createGitRepository("zedbee-init-stale-eval-");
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
    await repository.write(
      "prettier.config.mjs",
      "export default { printWidth: 100 };\n",
    );
    // First run evaluates and binds the working-copy bytes.
    const evaluate = {
      cwd: repository.root,
      profile: "recommended" as const,
      hook: "none" as const,
      formatting: "copy" as const,
      trustProjectPrettier: true,
      yes: true,
      format: "json" as const,
      color: false,
      animations: false,
    };
    await executeInitCommand(
      evaluate,
      terminal(false),
      dependencies(repository.root),
    );
    const first = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(first).toContain('"printWidth": 100');

    // Change the evaluated configuration; a second copy run re-evaluates the
    // new working-copy bytes. The newly present plugin limitation blocks the
    // non-interactive copy instead of silently reusing the previously bound
    // import, and the previously written configuration is left untouched.
    await repository.write(
      "prettier.config.mjs",
      "export default { printWidth: 100, plugins: ['p'] };\n",
    );
    const io = terminal(false);
    const second = await executeInitCommand(
      evaluate,
      io,
      dependencies(repository.root),
    );
    expect(second).toBe(2);
    expect(io.stderr.join("")).toMatch(/unresolved limitations/u);
    const config = await readFile(
      join(repository.root, ".zedbeerc.jsonc"),
      "utf8",
    );
    expect(config).toBe(first);
  });

  it("refuses an apply whose evaluated configuration bytes changed after the preview", async () => {
    const repository = await createGitRepository("zedbee-init-stale-bytes-");
    await repository.write("prettier.config.mjs", "export default {};\n");
    const original = await readFile(
      join(repository.root, "prettier.config.mjs"),
      "utf8",
    );
    const sha256 = (value: string): string =>
      createHash("sha256").update(value, "utf8").digest("hex");
    const after = '{"schemaVersion":2,"profile":"fast"}\n';
    const proposal: InitProposal = {
      repositoryRoot: repository.root,
      profile: "fast",
      hook: "none",
      hookActivation: {
        status: "not-requested",
        message: "No pre-commit integration was requested.",
      },
      detectedEnvironments: [],
      recommendedChecks: [],
      vulnerabilityScanningAvailable: false,
      osvUnavailable: "block",
      networkChecks: [],
      limitations: [],
      formatting: "copy",
      executableEvaluatedConfigs: [
        {
          path: "prettier.config.mjs",
          sha256: sha256(original),
        },
      ],
      files: [initFileChange(".zedbeerc.jsonc", null, after, 0o644)],
    };

    // The evaluated file changes after the preview; apply must refuse and
    // write nothing.
    await repository.write(
      "prettier.config.mjs",
      "export default { changed: true };\n",
    );
    await expect(applyInitProposal(proposal)).rejects.toThrow(
      /changed after the preview/u,
    );
    await expect(
      readFile(join(repository.root, ".zedbeerc.jsonc"), "utf8"),
    ).rejects.toThrow();
  });

  it("refuses an apply when any evaluated configuration scope changes", async () => {
    const repository = await createGitRepository(
      "zedbee-init-stale-scoped-bytes-",
    );
    await repository.write("prettier.config.mjs", "export default {};\n");
    await repository.write(
      "packages/app/prettier.config.mjs",
      "export default { semi: false };\n",
    );
    const sha256 = (value: string): string =>
      createHash("sha256").update(value, "utf8").digest("hex");
    const proposal = {
      repositoryRoot: repository.root,
      profile: "fast",
      hook: "none",
      hookActivation: {
        status: "not-requested",
        message: "No pre-commit integration was requested.",
      },
      detectedEnvironments: [],
      recommendedChecks: [],
      vulnerabilityScanningAvailable: false,
      osvUnavailable: "block",
      networkChecks: [],
      limitations: [],
      formatting: "copy",
      executableEvaluatedConfigs: [
        {
          path: "prettier.config.mjs",
          sha256: sha256("export default {};\n"),
        },
        {
          path: "packages/app/prettier.config.mjs",
          sha256: sha256("export default { semi: false };\n"),
        },
      ],
      files: [
        initFileChange(
          ".zedbeerc.jsonc",
          null,
          '{"schemaVersion":2,"profile":"fast"}\n',
          0o644,
        ),
      ],
    } as unknown as InitProposal;

    await repository.write(
      "packages/app/prettier.config.mjs",
      "export default { semi: true };\n",
    );

    await expect(applyInitProposal(proposal)).rejects.toThrow(
      /changed after the preview/u,
    );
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

it("refuses to generate a broken hook when Zedbee is not installed", async () => {
  const repo = await createGitRepository();
  await repo.write("web/package.json", '{"name":"web"}');
  const io = terminal(false);
  const deps = { ...dependencies(repo.root), resolveHookCommand };
  const result = await executeInitCommand(
    {
      cwd: repo.root,
      profile: "fast",
      hook: "raw",
      yes: true,
      format: "text",
      color: false,
      animations: false,
    },
    io,
    deps,
  );
  expect(result).toBe(2);
  expect(io.stderr.join("")).toMatch(/Install zedbee.*web/);
  await expect(repo.read(".git/hooks/pre-commit")).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(repo.read(".zedbeerc.jsonc")).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it.each(["install", "cancel"] as const)(
  "interactive setup can %s at the missing-install selector",
  async (choice) => {
    const repo = await createGitRepository();
    await repo.write(".gitignore", "node_modules/\n");
    await repo.write("e2e/package.json", '{"name":"tests"}');
    await repo.write("web/package.json", '{"name":"web"}');
    const io = terminal(true);
    let prompted = false;
    let reviewed = false;
    const deps: InitCommandDependencies = {
      ...dependencies(repo.root),
      resolveHookCommand,
      async installProject(root, targets) {
        prompted = true;
        expect(root).toBe(repo.root);
        expect(targets.map((target) => target.projectRoot)).toEqual([
          "e2e",
          "web",
        ]);
        if (choice === "cancel") return false;
        await repo.write(
          "web/package.json",
          '{"devDependencies":{"zedbee":"*"}}',
        );
        await repo.write(
          "web/node_modules/zedbee/package.json",
          '{"name":"zedbee","bin":"dist/cli.js"}',
        );
        await repo.write("web/node_modules/zedbee/dist/cli.js", "");
        await repo.write(
          "web/node_modules/zedbee/schema/zedbee.schema.json",
          "{}",
        );
        return true;
      },
      async confirm(proposal) {
        reviewed = true;
        return proposal;
      },
    };
    expect(
      await executeInitCommand(
        {
          cwd: repo.root,
          profile: "fast",
          hook: "raw",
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
    expect(reviewed).toBe(choice === "install");
    if (choice === "install") {
      expect(parseJsonc(await repo.read(".zedbeerc.jsonc")).$schema).toBe(
        "./web/node_modules/zedbee/schema/zedbee.schema.json",
      );
      expect(await repo.read(".git/hooks/pre-commit")).toContain(
        "web/node_modules/zedbee/dist/checkout/start.mjs",
      );
    } else {
      expect(io.stdout.join("")).toContain("initialization cancelled");
      await expect(repo.read(".zedbeerc.jsonc")).rejects.toMatchObject({
        code: "ENOENT",
      });
    }
    expect(JSON.parse(await repo.read("e2e/package.json"))).toEqual({
      name: "tests",
    });
  },
);

it.each(["raw", "none"] as const)(
  "uses the nested installation's editor schema with a %s hook",
  async (hook) => {
    const repo = await createGitRepository();
    await repo.write(".gitignore", "node_modules/\n");
    await repo.write("e2e/package.json", '{"name":"tests"}');
    await repo.write("web/package.json", '{"devDependencies":{"zedbee":"*"}}');
    await repo.write(
      "web/node_modules/zedbee/package.json",
      '{"name":"zedbee","bin":{"zedbee":"dist/cli.js"}}',
    );
    await repo.write("web/node_modules/zedbee/dist/cli.js", "");
    await repo.write("web/node_modules/zedbee/schema/zedbee.schema.json", "{}");
    const io = terminal(false);
    const options = {
      cwd: repo.root,
      profile: "fast" as const,
      hook,
      yes: true,
      format: "json" as const,
      color: false,
      animations: false,
    };
    const deps = { ...dependencies(repo.root), resolveHookCommand };
    expect(
      await executeInitCommand(options, io, deps),
      io.stderr.join(""),
    ).toBe(0);
    expect(parseJsonc(await repo.read(".zedbeerc.jsonc")).$schema).toBe(
      "./web/node_modules/zedbee/schema/zedbee.schema.json",
    );
    await repo.write(
      ".zedbeerc.jsonc",
      '{\n// Keep this comment.\n"$schema":"./node_modules/zedbee/schema/zedbee.schema.json","schemaVersion":2,"profile":"fast"\n}\n',
    );
    expect(
      await executeInitCommand(options, io, deps),
      io.stderr.join(""),
    ).toBe(0);
    const config = await repo.read(".zedbeerc.jsonc");
    expect(parseJsonc(config).$schema).toBe(
      "./web/node_modules/zedbee/schema/zedbee.schema.json",
    );
    expect(config).toContain("// Keep this comment.");
  },
);

it.each(["before", "confirmation", "write"] as const)(
  "does not retain setup files after cancellation at %s",
  async (phase) => {
    const repo = await createGitRepository();
    await repo.write("package.json", '{"name":"demo"}');
    const controller = new AbortController();
    const deps = dependencies(repo.root);
    const opts = {
      cwd: repo.root,
      profile: "recommended",
      hook: "none",
      format: "text",
      yes: phase === "before",
      color: false,
      animations: false,
      signal: controller.signal,
    } as const;
    if (phase === "before") controller.abort();
    deps.confirm = async (proposal, prompt) => {
      expect(prompt.signal).toBe(controller.signal);
      if (phase === "confirmation") controller.abort();
      else {
        await expect(
          applyInitProposal(proposal, {
            signal: controller.signal,
            beforeWrite: () => controller.abort(),
          }),
        ).rejects.toThrow();
      }
      return proposal;
    };
    expect(await executeInitCommand(opts, terminal(true), deps)).toBe(2);
    await expect(repo.read(".zedbeerc.jsonc")).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

it.each(["absent", "local", "inherited"] as const)(
  "restores the %s hook setting after a late trust-write failure",
  async (scope) => {
    const repo = await createGitRepository();
    const old = scope === "absent" ? null : "prior-hooks";
    if (scope === "local")
      await repo.git(["config", "--local", "core.hooksPath", "prior-hooks"]);
    if (scope === "inherited") {
      await repo.write(
        "included.gitconfig",
        "[core]\n  hooksPath = prior-hooks\n",
      );
      await repo.git([
        "config",
        "--local",
        "include.path",
        join(repo.root, "included.gitconfig"),
      ]);
    }
    const { canonicalTrustRoot } =
      await import("../../../src/git/common-directory.js");
    const key = projectPrettierTrustKey(
      await canonicalTrustRoot(repo.root),
      ".",
    );
    for (let n = 0; n < 2; n++)
      await repo.git(["config", "--local", "--add", key, "v1"]);
    const initial = createInitProposal(await inspectRepository(repo.root), {
      repositoryRoot: repo.root,
      profile: "recommended",
      hook: "none",
    });
    const proposal: InitProposal = {
      ...initial,
      files: [initFileChange(".zedbeerc.jsonc", null, "{}", 0o644)],
      hooksPathChange: { before: old, after: ".husky/_" },
      projectPrettierTrustRoots: ["."],
      projectPrettierTrustConfirmed: true,
    };
    const before = await repo.git([
      "rev-parse",
      "--git-path",
      "hooks/pre-commit",
    ]);
    await expect(applyInitProposal(proposal)).rejects.toThrow(
      /was rolled back/u,
    );
    expect(
      await repo.git(["rev-parse", "--git-path", "hooks/pre-commit"]),
    ).toEqual(before);
    expect(
      (await repo.git(["config", "--local", "--get", "core.hooksPath"]))
        .exitCode,
    ).toBe(scope === "local" ? 0 : 1);
    await expect(repo.read(".zedbeerc.jsonc")).rejects.toMatchObject({
      code: "ENOENT",
    });
  },
);

it("reports an applied setup separately when the usage preference is busy", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"demo"}');
  const deps = dependencies(repo.root);
  deps.confirm = async (p) => ({ ...p, telemetryEnabled: false });
  deps.saveTelemetryPreference = () => {
    throw new Error("busy");
  };
  let collected = false;
  const io = terminal(true);
  expect(
    await executeInitCommand(
      {
        cwd: repo.root,
        profile: "fast",
        hook: "none",
        format: "text",
        yes: false,
        animations: false,
        color: false,
        telemetrySummary: () => {
          collected = true;
        },
      },
      io,
      deps,
    ),
  ).toBe(0);
  expect(await repo.read(".zedbeerc.jsonc")).toContain("schemaVersion");
  expect(io.stderr.join("")).toContain("TELEMETRY_PREFERENCE_SAVE_FAILED");
  expect(collected).toBe(false);
});

it.each(["fast", "thorough"] as const)(
  "preserves %s on a noninteractive rerun without an explicit profile",
  async (profile) => {
    const repository = await createGitRepository();
    await repository.write("package.json", '{"name":"fixture"}');
    const config = `{\n  // retain this comment\n  "schemaVersion": 2,\n  "profile": "${profile}"\n}\n`;
    await repository.write(".zedbeerc.jsonc", config);
    const options = {
      cwd: repository.root,
      hook: "none",
      yes: true,
      format: "json",
      color: false,
      animations: false,
    } as const;
    const output = terminal();
    expect(await executeInitCommand(options, output)).toBe(0);
    const after = await repository.read(".zedbeerc.jsonc");
    expect(after).toContain(`"profile": "${profile}"`);
    expect(after).toContain("// retain this comment");
    expect(JSON.parse(output.stdout.join("")).proposal.profile).toBe(profile);
    expect(
      await executeInitCommand(
        { ...options, profile: "recommended" },
        terminal(),
      ),
    ).toBe(0);
    expect(await repository.read(".zedbeerc.jsonc")).toContain(
      '"profile": "recommended"',
    );
  },
);

it("auto-detects root Husky with the installation in web for a headless preview", async () => {
  const repo = await createGitRepository();
  await repo.write(
    "web/package.json",
    JSON.stringify({
      name: "web",
      devDependencies: { husky: "*", zedbee: "*" },
    }),
  );
  await repo.write(
    "web/node_modules/zedbee/package.json",
    JSON.stringify({ name: "zedbee", bin: "dist/cli.js" }),
  );
  await repo.write("web/node_modules/zedbee/dist/cli.js", "// fixture\n");
  const legacy = `(cd "$(git rev-parse --show-toplevel)" && node './web/node_modules/zedbee/dist/cli.js' scan --hook-invocation)`;
  await repo.write(
    ".husky/pre-commit",
    `#!/bin/sh\nprintf existing\\n\n${legacy} || exit $?\n`,
  );
  await repo.git(["config", "core.hooksPath", ".husky/_"]);
  const io = terminal(false);
  const deps = {
    ...dependencies(repo.root),
    resolveHookCommand: () => resolveHookCommand(repo.root),
  };
  const result = await executeInitCommand(
    {
      cwd: repo.root,
      hook: "auto",
      yes: false,
      format: "text",
      color: false,
      animations: false,
    },
    io,
    deps,
  );
  expect(result).toBe(0);
  expect(io.stdout.join("")).toContain("Hook: husky");
  expect(io.stdout.join("")).not.toContain("Hook: none");
  expect(await repo.read(".husky/pre-commit")).toContain("printf existing");
});
