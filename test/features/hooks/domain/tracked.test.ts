import { chmod, lstat, readFile, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { execa } from "execa";
import { describe, expect, it } from "vitest";
import { detectHookIntegration } from "../../../../src/features/hooks/domain/detect.js";
import {
  activateTrackedHooks,
  installTrackedHooks,
} from "../../../../src/features/init/domain/tracked-hooks.js";
import { createInitProposal } from "../../../../src/features/init/domain/proposal.js";
import { applyInitProposal } from "../../../../src/features/init/domain/apply-proposal.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

describe("tracked hook installation", () => {
  it.each([
    "#!/bin/sh\nnpx --no-install zedbee scan\n",
    "#!/bin/sh\nnpx --no-install zedbee scan --hook-invocation\n",
  ])(
    "migrates either stock raw hook without treating it as custom",
    async (script) => {
      const repo = await createGitRepository("zedbee-tracked-stock-");
      await repo.write("package.json", '{"name":"fixture"}');
      await repo.write(".git/hooks/pre-commit", script);
      await chmod(join(repo.root, ".git/hooks/pre-commit"), 0o755);
      await expect(
        detectHookIntegration(repo.root, "tracked"),
      ).resolves.toMatchObject({ hook: "husky" });
    },
  );

  it("does not let clone activation disable a teammate's custom local hooks", async () => {
    const repo = await createGitRepository("zedbee-tracked-clone-local-");
    await repo.write(".husky/pre-commit", "#!/bin/sh\nexit 0\n");
    await repo.write(".git/hooks/commit-msg", "#!/bin/sh\nexit 19\n");
    await chmod(join(repo.root, ".git/hooks/commit-msg"), 0o755);
    await expect(installTrackedHooks(repo.root)).rejects.toThrow();
    expect(
      (await repo.git(["hook", "run", "commit-msg", "--", "message"])).exitCode,
    ).toBe(19);
  });
  it("refuses a symlinked Git config without writing the proposed files", async () => {
    const repo = await createGitRepository("zedbee-tracked-config-");
    const outside = await createGitRepository("zedbee-tracked-config-outside-");
    await repo.write("package.json", '{"name":"fixture"}');
    const integration = await detectHookIntegration(repo.root, "tracked");
    const proposal = createInitProposal(await inspectRepository(repo.root), {
      repositoryRoot: repo.root,
      profile: "recommended",
      hook: integration.hook,
      hookChanges: integration.changes,
      hooksPathChange: integration.hooksPathChange,
    });
    const before = await outside.read(".git/config");
    await unlink(join(repo.root, ".git/config"));
    await symlink(
      join(outside.root, ".git/config"),
      join(repo.root, ".git/config"),
    );
    await expect(applyInitProposal(proposal)).rejects.toThrow();
    expect(await outside.read(".git/config")).toBe(before);
    await expect(repo.read(".husky/pre-commit")).rejects.toThrow();
  });
  it.each([
    "#!/usr/bin/env node\nprocess.exit(0);\n",
    "#!/bin/bash\n[[ -f package.json ]]\n",
  ])(
    "refuses to migrate a hook whose interpreter would change",
    async (script) => {
      const repo = await createGitRepository("zedbee-tracked-interpreter-");
      await repo.write("package.json", '{"name":"fixture"}');
      await repo.write(".git/hooks/commit-msg", script);
      await chmod(join(repo.root, ".git/hooks/commit-msg"), 0o755);
      await expect(
        detectHookIntegration(repo.root, "tracked"),
      ).rejects.toThrow();
      expect(await repo.read(".git/hooks/commit-msg")).toBe(script);
    },
  );

  it("refuses to disable an unsupported existing Git hook", async () => {
    const repo = await createGitRepository("zedbee-tracked-other-hook-");
    await repo.write("package.json", '{"name":"fixture"}');
    await repo.write(".git/hooks/reference-transaction", "#!/bin/sh\nexit 0\n");
    await chmod(join(repo.root, ".git/hooks/reference-transaction"), 0o755);
    await expect(detectHookIntegration(repo.root, "tracked")).rejects.toThrow();
  });
  it("activates Git and preserves prepare without running project scripts or disabled hooks", async () => {
    const repo = await createGitRepository("zedbee-tracked-");
    await repo.write(
      "package.json",
      JSON.stringify({
        name: "fixture",
        scripts: {
          prepare: "node -e \"throw Error('must not run')\"",
          test: "original",
        },
      }),
    );
    // Only POSIX can disable a hook by clearing its executable bits.
    if (process.platform !== "win32") {
      await repo.write(".git/hooks/pre-commit", "#!/bin/sh\nexit 19\n");
      await chmod(join(repo.root, ".git/hooks/pre-commit"), 0o644);
    }
    const integration = await detectHookIntegration(repo.root, "tracked");
    const proposal = createInitProposal(await inspectRepository(repo.root), {
      repositoryRoot: repo.root,
      profile: "recommended",
      hook: integration.hook,
      hookChanges: integration.changes,
      hookActivation: integration.activation,
      hooksPathChange: integration.hooksPathChange,
    });
    await applyInitProposal(proposal);
    const manifest = JSON.parse(await repo.read("package.json"));
    expect(manifest.scripts.prepare).toBe(
      `node -e "throw Error('must not run')" && node -e "require('fs').existsSync('.husky/install.mjs')&&import('./.husky/install.mjs')"`,
    );
    expect(manifest.scripts.test).toBe("original");
    expect((await repo.git(["config", "core.hooksPath"])).stdout).toBe(
      ".husky/_",
    );
    await repo.write("node_modules/.bin/zedbee", "#!/bin/sh\nexit 23\n");
    await chmod(join(repo.root, "node_modules/.bin/zedbee"), 0o755);
    if (process.platform === "win32")
      await repo.write("node_modules/.bin/zedbee.cmd", "@exit /b 23\r\n");
    const invoked = await repo.git(["hook", "run", "pre-commit"]);
    expect(invoked.exitCode, invoked.stderr).toBe(23);
    expect(
      (await detectHookIntegration(repo.root, "auto")).activation.status,
    ).toBe("active");
  });

  it("installs from a copy of package.json without the .husky folder", async () => {
    const repo = await createGitRepository("zedbee-tracked-image-");
    await repo.write("package.json", '{"name":"fixture","type":"module"}');
    const { changes } = await detectHookIntegration(repo.root, "tracked");
    const manifest = changes!.find(
      (change) => change.relativePath === "package.json",
    )!;
    await repo.write("package.json", manifest.after);
    const prepare = () =>
      execa(JSON.parse(manifest.after).scripts.prepare as string, {
        cwd: repo.root,
        shell: true,
        reject: false,
      });

    expect((await prepare()).exitCode).toBe(0);

    await repo.write(".husky/install.mjs", 'throw new Error("installer ran");');
    const failed = await prepare();
    expect(failed.exitCode).not.toBe(0);
    expect(failed.stderr).toContain("installer ran");
  });

  it("does not break a production install when the dev dependency is absent", async () => {
    const repo = await createGitRepository("zedbee-tracked-production-");
    await repo.write("package.json", '{"name":"fixture"}');
    const integration = await detectHookIntegration(repo.root, "tracked");
    const installer = integration.changes!.find(
      (change) => change.relativePath === ".husky/install.mjs",
    )!;
    await repo.write(installer.relativePath, installer.after);
    const result = await execa(process.execPath, [".husky/install.mjs"], {
      cwd: repo.root,
      reject: false,
    });
    expect(result.exitCode).toBe(0);
    expect(
      (await repo.git(["config", "--get", "core.hooksPath"])).exitCode,
    ).toBe(1);
  });

  it("reinstalls the dispatcher for a clone without executing its existing hooks", async () => {
    const repo = await createGitRepository("zedbee-tracked-clone-");
    await repo.write(".husky/pre-commit", "#!/bin/sh\nexit 17\n");
    await installTrackedHooks(repo.root);
    await chmod(join(repo.root, ".husky/_/pre-commit"), 0o644);
    await installTrackedHooks(repo.root);
    if (process.platform !== "win32")
      expect(
        (await lstat(join(repo.root, ".husky/_/pre-commit"))).mode & 0o111,
      ).not.toBe(0);
    expect((await repo.git(["hook", "run", "pre-commit"])).exitCode).toBe(17);
    expect(await readFile(join(repo.root, ".husky/pre-commit"), "utf8")).toBe(
      "#!/bin/sh\nexit 17\n",
    );
  });

  it("refuses a symbolic-link dispatcher directory before reading or changing targets", async () => {
    const repo = await createGitRepository("zedbee-tracked-symlink-");
    const outside = await createGitRepository("zedbee-tracked-outside-");
    await repo.write("package.json", '{"name":"fixture"}');
    await repo.write(".husky/placeholder", "");
    await outside.write("h", "private runtime");
    await symlink(outside.root, join(repo.root, ".husky/_"));
    await expect(detectHookIntegration(repo.root, "tracked")).rejects.toThrow();
    expect(await outside.read("h")).toBe("private runtime");
  });
});

describe("stock Husky adoption", () => {
  it("preserves a customized dispatcher without staging or replacing it", async () => {
    const repo = await createGitRepository("zedbee-custom-dispatcher-");
    await repo.git(["config", "core.hooksPath", ".husky/_"]);
    await repo.write(".husky/_/pre-commit", "#!/bin/sh\nexit 17\n");
    await repo.write(".husky/pre-commit", "#!/bin/sh\nexit 0\n");

    const integration = await detectHookIntegration(repo.root, "husky");
    expect(integration.activation.status).toBe("pending");
    expect(integration.changes?.map((change) => change.relativePath)).toEqual([
      ".husky/pre-merge-commit",
    ]);
    await expect(installTrackedHooks(repo.root)).rejects.toThrow(
      "customized Husky dispatcher",
    );
    expect(await repo.read(".husky/_/pre-commit")).toBe("#!/bin/sh\nexit 17\n");
    expect((await repo.git(["diff", "--cached", "--name-only"])).stdout).toBe(
      "",
    );

    await repo.git(["config", "--unset", "core.hooksPath"]);
    const output = { value: "" };

    expect(
      await activateTrackedHooks(repo.root, (chunk) => {
        output.value += chunk;
      }),
    ).toBe(2);
    expect(output.value).toBe(
      "Zedbee could not activate tracked hooks safely. " +
        "Zedbee will not replace a customized Husky dispatcher. " +
        "Use the existing hook installation command.\n",
    );
  });
});

it("refuses a repository-only bootstrap over a tracked runtime with no configured hook path", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"name":"fixture"}');
  await repo.write(".husky/_/h", "existing tracked content\n");
  expect((await repo.git(["add", "-f", ".husky/_/h"])).exitCode).toBe(0);
  const before = (await repo.git(["diff", "--cached", "--binary"])).stdout;
  await expect(detectHookIntegration(repo.root, "repository")).rejects.toThrow(
    "existing tracked Husky runtime",
  );
  expect(await repo.read(".husky/_/h")).toBe("existing tracked content\n");
  expect((await repo.git(["diff", "--cached", "--binary"])).stdout).toBe(
    before,
  );
});

it("keeps ordinary Husky refresh separate from explicit runtime tracking", async () => {
  const repo = await createGitRepository();
  await repo.write(
    "package.json",
    '{"devDependencies":{"husky":"9.1.7"},"scripts":{"prepare":"husky"}}',
  );
  await installTrackedHooks(repo.root);
  const preview = await detectHookIntegration(repo.root, "husky");
  expect(preview.changes?.map((change) => change.relativePath)).toEqual([
    ".husky/pre-merge-commit",
  ]);
  expect(preview.activation.remediation ?? "").not.toContain("git add");
  const tracked = await detectHookIntegration(repo.root, "tracked");
  expect(tracked.changes?.map((change) => change.relativePath)).toContain(
    ".husky/_/h",
  );
  expect(tracked.activation.remediation).toContain("git add");
  expect((await repo.git(["diff", "--cached", "--name-only"])).stdout).toBe("");
});

it("reports partially tracked runtime and maintains fully tracked stock dispatchers", async () => {
  const repo = await createGitRepository();
  await repo.write("package.json", '{"devDependencies":{"husky":"9.1.7"}}');
  await installTrackedHooks(repo.root);
  expect((await repo.git(["add", "-f", ".husky/_/h"])).exitCode).toBe(0);
  const partial = await detectHookIntegration(repo.root, "husky");
  expect(partial.activation.message).toContain("partially tracked");
  expect(partial.changes?.map((change) => change.relativePath)).toEqual([
    ".husky/pre-merge-commit",
  ]);
  const { TRACKED_HOOK_NAMES } =
    await import("../../../../src/features/hooks/domain/install.js");
  expect(
    (
      await repo.git([
        "add",
        "--chmod=+x",
        "-f",
        "--",
        ...TRACKED_HOOK_NAMES.map((name) => ".husky/_/" + name),
      ])
    ).exitCode,
  ).toBe(0);
  expect(
    (await repo.git(["add", "-f", "--", ".husky/_/LICENSE.zedbee-husky"]))
      .exitCode,
  ).toBe(0);
  const current = await detectHookIntegration(repo.root, "husky");
  expect(current.changes?.map((change) => change.relativePath)).toContain(
    ".husky/_/h",
  );
  expect(current.activation.remediation).toBeUndefined();
  expect(current.activation.worktreeSupport).toBe(true);
  await repo.write(".husky/_/pre-commit", "#!/bin/sh\necho custom\n");
  const custom = await detectHookIntegration(repo.root, "husky");
  expect(custom.activation.runtimeTracking).toBe("tracked");
  expect(custom.activation.worktreeSupport).toBeUndefined();
});
