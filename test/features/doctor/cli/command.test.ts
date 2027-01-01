import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  executeDoctorCommand,
  type DoctorCommandOptions,
} from "../../../../src/features/doctor/cli/command.js";
import type { Diagnostic } from "../../../../src/features/doctor/contract/diagnostic-types.js";
import {
  createDefaultDiagnosticProbe,
  DOCTOR_DIAGNOSTIC_IDS,
  defaultDiagnosticProbe,
  diagnoseSetup,
  runDiagnostics,
  type DiagnosticProbe,
} from "../../../../src/features/doctor/domain/diagnostics.js";
import { OsvUnavailableError } from "../../../../src/features/vulnerabilities/domain/osv/errors.js";
import { NODE_ENGINE_RANGE } from "../../../../src/features/doctor/domain/node-support.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { stripAnsi } from "../../../helpers/terminal-frame.js";
import { captureCommandIO } from "../../../helpers/command-io.js";

const passProbe: DiagnosticProbe = async (id) => ({
  id,
  status: "pass",
  message: `${id} is ready.`,
});

function doctorOptions(
  overrides: Partial<DoctorCommandOptions> = {},
): DoctorCommandOptions {
  return {
    cwd: "/repo",
    format: "auto",
    environment: {},
    color: true,
    ...overrides,
  } as DoctorCommandOptions;
}

describe("doctor diagnostics", () => {
  it("finds the shipped third-party notices without a persisted license inventory", async () => {
    const diagnostic = await defaultDiagnosticProbe("license-notices", {
      cwd: "/unused",
      environment: {},
    });

    expect(diagnostic).toEqual({
      id: "license-notices",
      status: "pass",
      message: "Third-party license notices are present.",
    });
  });

  it("uses Node-native security and connectivity diagnostics only", () => {
    expect(DOCTOR_DIAGNOSTIC_IDS).toEqual(
      expect.arrayContaining([
        "secretlint-readiness",
        "lockfile-support",
        "osv-connectivity",
      ]),
    );
    expect(DOCTOR_DIAGNOSTIC_IDS).not.toEqual(
      expect.arrayContaining([
        "managed-engines",
        "managed-engine-checksums",
        "offline-database",
      ]),
    );
  });

  it.each([
    ["22.13.0", "fail"],
    ["22.16.99", "fail"],
    ["23.0.0", "fail"],
    ["23.99.99", "fail"],
    ["24.0.0", "fail"],
    ["24.1.99", "fail"],
    ["22.17.0", "pass"],
    ["22.23.2", "pass"],
    ["24.2.0", "pass"],
    ["24.20.0", "pass"],
    ["25.0.0", "pass"],
    ["26.0.0", "pass"],
    ["not-a-version", "fail"],
    ["22.17.0-rc.1", "fail"],
    ["24.2.0-rc.1", "fail"],
  ] as const)("reports Node.js %s as %s", async (nodeVersion, status) => {
    const probe = createDefaultDiagnosticProbe({ nodeVersion });

    const expected =
      status === "pass"
        ? {
            id: "node",
            status,
            message: `Node.js satisfies ${NODE_ENGINE_RANGE}.`,
          }
        : {
            id: "node",
            status,
            message: `Node.js does not satisfy ${NODE_ENGINE_RANGE}.`,
            remediation: `Install a Node.js version matching ${NODE_ENGINE_RANGE}.`,
          };

    await expect(
      probe("node", { cwd: "/repo", environment: {} }),
    ).resolves.toEqual(expected);
  });

  it("runs every setup diagnostic without invoking a scan", async () => {
    const visited: string[] = [];
    const diagnostics = await runDiagnostics(
      async (id, context) => {
        visited.push(id);
        expect(context.cwd).toBe("/repo");
        return passProbe(id, context);
      },
      { cwd: "/repo", environment: {} },
    );

    expect(visited).toEqual(DOCTOR_DIAGNOSTIC_IDS);
    expect(diagnostics.map(({ id }) => id)).toEqual(DOCTOR_DIAGNOSTIC_IDS);
  });

  it("converts probe crashes into sanitized failures", async () => {
    const diagnostics = await runDiagnostics(
      async (id) => {
        if (id === "secretlint-readiness")
          throw new Error("token=/private/tmp/secret");
        return passProbe(id, { cwd: "/repo", environment: {} });
      },
      { cwd: "/repo", environment: {} },
    );

    expect(diagnostics.find(({ id }) => id === "secretlint-readiness")).toEqual(
      {
        id: "secretlint-readiness",
        status: "fail",
        message: "The diagnostic could not be completed.",
        remediation:
          "Run zedbee doctor again after correcting the reported setup issue.",
      },
    );
    expect(JSON.stringify(diagnostics)).not.toContain(
      "token=/private/tmp/secret",
    );
  });

  it("preserves precise config validation failures in the config diagnostic", async () => {
    const repository = await createGitRepository("zedbee-doctor-config-");
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"checks":{"formatting":{"settings":{"parser":"secret-parser-name"}}}}',
    );
    await repository.commitAll("fixture");

    const diagnostic = await defaultDiagnosticProbe("config", {
      cwd: repository.root,
      environment: {},
    });

    expect(diagnostic).toEqual({
      id: "config",
      status: "fail",
      message: expect.stringContaining("checks.formatting.settings.parser"),
      remediation: "Correct .zedbeerc.jsonc and run zedbee doctor again.",
    });
    expect(diagnostic.message).not.toContain("secret-parser-name");
  });

  it("says once that there is no repository", async () => {
    const folder = await mkdtemp(join(tmpdir(), "zedbee-doctor-outside-"));
    try {
      const diagnostics = await diagnoseSetup(
        { cwd: folder, environment: {} },
        {
          acquireServiceExecutor: () =>
            Promise.reject(new Error("not needed here")),
        },
      );
      const messages = new Map(
        diagnostics.map(({ id, message }) => [id, message]),
      );
      expect(messages.get("git")).toContain("could not open a repository here");
      for (const id of ["config", "snapshot-creation", "hook-state"])
        expect(messages.get(id)).toBe("Not checked: this needs a repository.");
    } finally {
      await rm(folder, { recursive: true });
    }
  });

  it.each([
    [
      "the working file is broken too",
      "{",
      "project-eslint",
      "Not checked: this needs valid settings.",
    ],
    [
      "only the staged file is broken",
      '{"schemaVersion":2}',
      "project-prettier",
      "The staged settings cannot be used. Invalid Zedbee configuration",
    ],
  ])("explains unusable settings when %s", async (_, working, id, expected) => {
    const repository = await createGitRepository("zedbee-doctor-settings-");
    await repository.write("package.json", "{}");
    await repository.write(".zedbeerc.jsonc", "{");
    await repository.commitAll("fixture");
    await repository.write(".zedbeerc.jsonc", working);
    const diagnostics = await diagnoseSetup(
      { cwd: repository.root, environment: {} },
      {
        acquireServiceExecutor: () =>
          Promise.reject(new Error("not needed here")),
      },
    );
    expect(
      diagnostics.find((diagnostic) => diagnostic.id === id)?.message,
    ).toContain(expected);
  });

  it("validates Secretlint directly without a managed executable", async () => {
    await expect(
      defaultDiagnosticProbe("secretlint-readiness", {
        cwd: "/repo",
        environment: {},
      }),
    ).resolves.toMatchObject({
      id: "secretlint-readiness",
      status: "pass",
      message: expect.stringContaining("Secretlint"),
    });
  });

  it("parses the staged JavaScript lockfile inventory", async () => {
    const repository = await createGitRepository("zedbee-doctor-lockfile-");
    await repository.write(
      "package.json",
      `${JSON.stringify({ name: "fixture", dependencies: { lodash: "4.17.21" } })}\n`,
    );
    await repository.write(
      "package-lock.json",
      `${JSON.stringify({
        name: "fixture",
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { lodash: "4.17.21" } },
          "node_modules/lodash": { version: "4.17.21" },
        },
      })}\n`,
    );
    await repository.commitAll("fixture");

    await expect(
      defaultDiagnosticProbe("lockfile-support", {
        cwd: repository.root,
        environment: {},
      }),
    ).resolves.toMatchObject({
      status: "pass",
      message: expect.stringContaining("package-lock.json"),
    });
  });

  it("requires an independent workspace's binary Bun inventory to be migrated", async () => {
    const repo = await createGitRepository("zedbee-doctor-bun-workspaces-");
    await repo.write(
      "package.json",
      JSON.stringify({ name: "root", workspaces: ["packages/*"] }),
    );
    await repo.write(
      "packages/legacy/package.json",
      JSON.stringify({ name: "legacy" }),
    );
    await repo.write(
      "bun.lock",
      JSON.stringify({
        lockfileVersion: 1,
        workspaces: { "": { name: "root" } },
        packages: {},
      }),
    );
    await repo.write("bun.lockb", "old binary");
    await repo.write("packages/legacy/bun.lockb", "independent binary");
    await repo.commitAll("workspace lockfiles");
    const result = await defaultDiagnosticProbe("lockfile-support", {
      cwd: repo.root,
      environment: {},
    });
    expect(result.status).toBe("fail");
    expect(result.remediation).toContain("save-text-lockfile");
  });

  it("ignores lockfile fixtures outside project roots", async () => {
    const repository = await createGitRepository(
      "zedbee-doctor-fixture-lockfile-",
    );
    await repository.write(
      "package.json",
      `${JSON.stringify({ name: "fixture", dependencies: { lodash: "4.17.21" } })}\n`,
    );
    await repository.write(
      "package-lock.json",
      `${JSON.stringify({
        name: "fixture",
        lockfileVersion: 3,
        packages: {
          "": { dependencies: { lodash: "4.17.21" } },
          "node_modules/lodash": { version: "4.17.21" },
        },
      })}\n`,
    );
    await repository.write(
      "test/fixtures/lockfiles/bun/bun.lockb",
      "intentional binary-lockfile fixture\n",
    );
    await repository.commitAll("fixture");

    await expect(
      defaultDiagnosticProbe("lockfile-support", {
        cwd: repository.root,
        environment: {},
      }),
    ).resolves.toMatchObject({
      status: "pass",
      message: expect.stringContaining("package-lock.json"),
    });
  });

  it.each([
    ["block", "fail"],
    ["warn", "warning"],
  ] as const)(
    "applies the configured OSV %s outage policy to connectivity",
    async (onUnavailable, expectedStatus) => {
      const repository = await createGitRepository("zedbee-doctor-osv-");
      await repository.write(
        "package.json",
        `${JSON.stringify({ name: "fixture" })}\n`,
      );
      await repository.write(
        ".zedbeerc.jsonc",
        `${JSON.stringify({
          schemaVersion: 2,
          checks: {
            vulnerabilities: { severity: "error", onUnavailable },
          },
        })}\n`,
      );
      await repository.commitAll("fixture");
      const probe = createDefaultDiagnosticProbe({
        osvClient: {
          query: async () => new Map(),
          probe: async () => {
            throw new OsvUnavailableError(
              "OSV_NETWORK_UNAVAILABLE",
              "Zedbee could not connect to OSV.",
            );
          },
        },
      });

      await expect(
        probe("osv-connectivity", {
          cwd: repository.root,
          environment: {},
        }),
      ).resolves.toMatchObject({
        status: expectedStatus,
        message: "Zedbee could not connect to OSV.",
        remediation: expect.stringContaining("onUnavailable"),
      });
    },
  );

  it("uses a constant synthetic OSV probe and sends no repository inventory", async () => {
    const repository = await createGitRepository("zedbee-doctor-osv-");
    await repository.write(
      "package.json",
      `${JSON.stringify({ name: "fixture" })}\n`,
    );
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        schemaVersion: 2,
        checks: { vulnerabilities: "error" },
      })}\n`,
    );
    await repository.commitAll("fixture");
    let probes = 0;
    const probe = createDefaultDiagnosticProbe({
      osvClient: {
        query: async () => {
          throw new Error("doctor must not submit a repository inventory");
        },
        probe: async () => {
          probes += 1;
        },
      },
    });

    await expect(
      probe("osv-connectivity", {
        cwd: repository.root,
        environment: {},
      }),
    ).resolves.toMatchObject({ status: "pass" });
    expect(probes).toBe(1);
  });

  it("describes the exact OSV disclosure and configured outage behavior", async () => {
    const repository = await createGitRepository("zedbee-doctor-disclosure-");
    await repository.write(
      "package.json",
      `${JSON.stringify({ name: "fixture" })}\n`,
    );
    await repository.write(
      ".zedbeerc.jsonc",
      `${JSON.stringify({
        schemaVersion: 2,
        checks: {
          vulnerabilities: { severity: "error", onUnavailable: "warn" },
        },
      })}\n`,
    );
    await repository.commitAll("fixture");

    const diagnostic = await defaultDiagnosticProbe(
      "online-service-disclosure",
      { cwd: repository.root, environment: {} },
    );

    expect(diagnostic).toMatchObject({ status: "warning" });
    expect(diagnostic.message).toContain(
      "package names, exact versions, and ecosystem identifiers",
    );
    expect(diagnostic.message).toContain("warn and allow commits");
    expect(diagnostic.message).toContain("file hashes are not sent");
    expect(diagnostic.message).not.toContain("deps.dev");
  });

  it("warns when an unrelated pre-commit hook exists", async () => {
    const repository = await createGitRepository("zedbee-doctor-hook-");
    const hookPath = join(repository.root, ".git/hooks/pre-commit");
    await writeFile(hookPath, "#!/bin/sh\nnpm test\n");
    await chmod(hookPath, 0o755);

    const diagnostic = await defaultDiagnosticProbe("hook-state", {
      cwd: repository.root,
      environment: {},
    });

    expect(diagnostic).toMatchObject({
      status: "warning",
      message: expect.stringContaining("does not invoke Zedbee"),
    });
  });

  it("passes only when a raw pre-commit hook actually invokes Zedbee", async () => {
    const repository = await createGitRepository("zedbee-doctor-hook-");
    const hookPath = join(repository.root, ".git/hooks/pre-commit");
    await writeFile(hookPath, "#!/bin/sh\nnpx --no-install zedbee scan\n");
    await chmod(hookPath, 0o755);

    const diagnostic = await defaultDiagnosticProbe("hook-state", {
      cwd: repository.root,
      environment: {},
    });

    expect(diagnostic).toMatchObject({ status: "pass" });
  });

  it("warns when simple-git-hooks is configured but not activated", async () => {
    const repository = await createGitRepository("zedbee-doctor-simple-");
    await writeFile(
      join(repository.root, "package.json"),
      `${JSON.stringify({
        "simple-git-hooks": {
          "pre-commit": "npx --no-install zedbee scan",
        },
      })}\n`,
    );

    const diagnostic = await defaultDiagnosticProbe("hook-state", {
      cwd: repository.root,
      environment: {},
    });

    expect(diagnostic).toMatchObject({
      status: "warning",
      message: expect.stringContaining("simple-git-hooks"),
      remediation: expect.stringContaining("simple-git-hooks"),
    });
  });

  it("warns precisely when Lefthook is configured but not activated", async () => {
    const repository = await createGitRepository("zedbee-doctor-lefthook-");
    await writeFile(
      join(repository.root, "lefthook.yml"),
      "pre-commit:\n  commands:\n    zedbee:\n      run: npx --no-install zedbee scan\n",
    );

    const diagnostic = await defaultDiagnosticProbe("hook-state", {
      cwd: repository.root,
      environment: {},
    });

    expect(diagnostic).toMatchObject({
      status: "warning",
      message: expect.stringContaining("configured but is not active"),
      remediation: expect.stringContaining("lefthook install"),
    });
  });

  it("passes an active Lefthook runner only when its config invokes Zedbee", async () => {
    const repository = await createGitRepository("zedbee-doctor-lefthook-");
    await writeFile(
      join(repository.root, "lefthook.yml"),
      "pre-commit:\n  commands:\n    zedbee:\n      run: npx --no-install zedbee scan\n",
    );
    const hookPath = join(repository.root, ".git/hooks/pre-commit");
    await writeFile(
      hookPath,
      [
        "#!/bin/sh",
        "call_lefthook()",
        "{",
        '  if test -n "$LEFTHOOK_BIN"; then',
        '    "$LEFTHOOK_BIN" "$@"',
        "  elif lefthook -h >/dev/null 2>&1; then",
        '    lefthook "$@"',
        "  fi",
        "}",
        'call_lefthook run "pre-commit" "$@"',
        "",
      ].join("\n"),
    );
    await chmod(hookPath, 0o755);

    const diagnostic = await defaultDiagnosticProbe("hook-state", {
      cwd: repository.root,
      environment: {},
    });

    expect(diagnostic).toMatchObject({ status: "pass" });
    expect(await readFile(hookPath, "utf8")).not.toContain("zedbee scan");
  });
});

describe("executeDoctorCommand", () => {
  it("renders one large colored Doctor panel in a wide interactive terminal", async () => {
    const io = captureCommandIO({ stdoutIsTTY: true, width: 100 });
    const renders: Array<{
      diagnostics: readonly Diagnostic[];
      options: { readonly width: number; readonly color: boolean };
    }> = [];
    const dependencies = {
      diagnose: async () => [
        { id: "git", status: "pass" as const, message: "Git is ready." },
        {
          id: "hook-state",
          status: "warning" as const,
          message: "No hook is installed.",
          remediation: "Run zedbee init.",
        },
        {
          id: "node",
          status: "fail" as const,
          message: "Node is too old.",
        },
      ],
      async renderDashboard(
        diagnostics: readonly Diagnostic[],
        options: { readonly width: number; readonly color: boolean },
      ) {
        renders.push({ diagnostics, options });
      },
    };

    await executeDoctorCommand(doctorOptions(), io, dependencies);

    expect(io.stdout).toEqual([]);
    expect(renders).toHaveLength(1);
    expect(renders[0]?.options).toEqual({ width: 100, color: true });
    expect(renders[0]?.diagnostics.map(({ id }) => id)).toEqual([
      "git",
      "hook-state",
      "node",
    ]);
  });

  it.each([
    [
      "narrow terminal",
      captureCommandIO({ stdoutIsTTY: true, width: 79 }),
      {},
      true,
    ],
    [
      "redirected output",
      captureCommandIO({ stdoutIsTTY: false, width: 120 }),
      {},
      false,
    ],
    [
      "dumb terminal",
      captureCommandIO({
        stdoutIsTTY: true,
        width: 120,
        env: { TERM: "dumb" },
      }),
      { environment: { TERM: "dumb" } },
      false,
    ],
    [
      "CI pseudo-terminal",
      captureCommandIO({ stdoutIsTTY: true, width: 120, env: { CI: "true" } }),
      { environment: { CI: "true" } },
      false,
    ],
  ] as const)(
    "uses linear text for %s",
    async (_name, io, overrides, expectsColor) => {
      await executeDoctorCommand(doctorOptions(overrides), io, {
        diagnose: async () => [
          { id: "git", status: "pass", message: "Git is ready." },
        ],
      });

      expect(stripAnsi(io.stdout.join(""))).toBe("PASS git: Git is ready.\n");
      expect(/\u001B\[[0-9;]*m/u.test(io.stdout.join(""))).toBe(expectsColor);
    },
  );

  it("lets explicit text force the plain view in a wide terminal", async () => {
    const io = captureCommandIO({ stdoutIsTTY: true, width: 120 });

    await executeDoctorCommand(doctorOptions({ format: "text" }), io, {
      diagnose: async () => [
        { id: "git", status: "pass", message: "Git is ready." },
        {
          id: "hook-state",
          status: "warning",
          message: "No hook is installed.",
          remediation: "Run zedbee init to configure a hook.",
        },
      ],
    });

    expect(io.stdout.join("")).toContain("\u001b[38;5;115mPASS");
    expect(io.stdout.join("")).toContain("\u001b[38;5;231mgit");
    expect(io.stdout.join("")).toContain("\u001b[38;5;145m: Git is ready.");
    expect(io.stdout.join("")).toContain("\u001b[38;5;221mWARNING");
    expect(io.stdout.join("")).toContain(
      "\u001b[38;5;221m  Remediation:\u001b[39m\u001b[38;5;231m Run \u001b[39m\u001b[38;5;221mzedbee init\u001b[39m\u001b[38;5;231m to configure a hook.\u001b[39m",
    );
    expect(io.stdout.join("")).toContain(
      "Git is ready.\u001b[39m\n\n\u001b[38;5;221mWARNING",
    );
  });

  it("returns zero for pass/warning diagnostics and deterministic JSON", async () => {
    const io = captureCommandIO();
    const result = await executeDoctorCommand(
      doctorOptions({ format: "json" }),
      io,
      {
        diagnose: async () => [
          { id: "git", status: "pass", message: "Git is ready." },
          {
            id: "hook-state",
            status: "warning",
            message: "No hook is installed.",
          },
        ],
      },
    );
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(io.stdout.join(""))).toEqual({
      schemaVersion: 2,
      command: "doctor",
      ...result,
    });
    expect(io.stderr).toEqual([]);
  });

  it("returns two on any failure and keeps piped text ANSI-free", async () => {
    const io = captureCommandIO();
    const result = await executeDoctorCommand(
      doctorOptions({ format: "text" }),
      io,
      {
        diagnose: async () => [
          {
            id: "node",
            status: "fail",
            message: "Node is too old.",
            remediation: "Install Node 22.13 or newer.",
          },
        ],
      },
    );
    expect(result.exitCode).toBe(2);
    expect(io.stdout.join("")).toContain("FAIL node: Node is too old.");
    expect(io.stdout.join("")).not.toMatch(/\u001B\[[0-9;]*m/u);
  });
});

it("stops scheduling probes when the current request is cancelled", async () => {
  const controller = new AbortController();
  const started: string[] = [];
  await expect(
    runDiagnostics(
      async (id) => {
        started.push(id);
        controller.abort();
        throw new Error("cancelled");
      },
      { cwd: "/repo", environment: {}, signal: controller.signal },
    ),
  ).rejects.toThrow();
  expect(started).toEqual([DOCTOR_DIAGNOSTIC_IDS[0]]);
});

it("delivers the original failed diagnosis once when the dashboard fails", async () => {
  const io = captureCommandIO({ stdoutIsTTY: true, width: 90 });
  const diagnostics = [
    { id: "node", status: "fail", message: "Retained failure detail" },
  ] as const;
  const result = await executeDoctorCommand(doctorOptions(), io, {
    diagnose: async () => diagnostics,
    renderDashboard: async () => {
      throw new Error("render");
    },
  });
  expect(result).toEqual({ exitCode: 2, diagnostics });
  expect(io.stdout).toHaveLength(1);
  expect(io.stdout[0]).toContain("Retained failure detail");
});

it.each([
  ["disabled", 0o644, "zedbee scan", "warning"],
  ["merge-only", 0o755, "zedbee scan --merge", "warning"],
  ["active", 0o755, "zedbee scan", "pass"],
  ["shadowed", 0o755, "lefthook run pre-commit", "warning"],
] as const)(
  "reports %s pre-commit activation accurately",
  async (kind, mode, command, status) => {
    if (kind === "disabled" && process.platform === "win32") return;
    const repo = await createGitRepository();
    const path = ".git/hooks/pre-commit";
    await repo.write(path, "#!/bin/sh\n" + command + "\n");
    await chmod(join(repo.root, path), mode);
    if (kind === "shadowed") {
      await repo.write(
        "lefthook.yaml",
        "pre-commit:\n  commands:\n    echo:\n      run: echo ok",
      );
      await repo.write(
        "lefthook.yml",
        "pre-commit:\n  commands:\n    check:\n      run: zedbee scan",
      );
    }
    expect(
      (
        await defaultDiagnosticProbe("hook-state", {
          cwd: repo.root,
          environment: {},
        })
      ).status,
    ).toBe(status);
  },
);
