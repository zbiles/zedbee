import { TRACKED_HUSKY_STAGING_COMMANDS } from "../../../../src/features/hooks/domain/install.js";
import { TRACKED_HOOK_NAMES } from "../../../../src/features/hooks/domain/install.js";
import { installTrackedHooks } from "../../../../src/features/init/domain/tracked-hooks.js";
import { cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { projectPrettierTrustKey } from "../../../../src/features/formatting/data/project-trust.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { applyInitProposal } from "../../../../src/features/init/domain/apply-proposal.js";
import { createInitProposal } from "../../../../src/features/init/domain/proposal.js";
import { initFileChange } from "../../../../src/shared/file-change.js";
import type { InitProposal } from "../../../../src/features/init/contract/types.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import {
  packageRoot,
  roots,
  terminal,
  fixture,
  dependencies,
} from "./command-fixture.js";

describe("executeInitCommand", () => {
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
});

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
      await import("../../../../src/core/git/common-directory.js");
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
