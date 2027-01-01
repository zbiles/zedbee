import { format } from "prettier";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseJsonc } from "jsonc-parser";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { TelemetryStore } from "../../../../src/features/telemetry/data/state.js";
import { applyInitProposal } from "../../../../src/features/init/domain/apply-proposal.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { roots, terminal, fixture, dependencies } from "./command-fixture.js";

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

  it("sets up with tracking off when the saved choice is damaged", async () => {
    const repository = await createGitRepository("zedbee-init-damaged-");
    await repository.write("package.json", '{"name":"fixture"}');
    const stateRoot = await mkdtemp(join(tmpdir(), "zedbee-init-preference-"));
    roots.push(stateRoot);
    const store = new TelemetryStore(join(stateRoot, "state"));
    store.setEnabled(true);
    await writeFile(join(store.directory, "state-v2.json"), '{"vers');
    const deps = dependencies(repository.root);
    deps.readTelemetryPreference = () => store.read()?.enabled !== false;
    deps.saveTelemetryPreference = (_env, enabled) => store.setEnabled(enabled);
    const offered: (boolean | undefined)[] = [];
    deps.confirm = (proposal) => {
      offered.push(proposal.telemetryEnabled);
      return Promise.resolve(proposal);
    };
    const io = terminal(true);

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

    expect(result).toBe(0);
    expect(offered).toEqual([false]);
    expect(io.stderr.join("")).toBe("");
    expect(store.read()?.enabled).toBe(false);
  });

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
      "Zedbee could not initialize this repository safely.\nRun zedbee doctor to check this repository.\n",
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
});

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
