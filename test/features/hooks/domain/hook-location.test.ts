import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectHookIntegration } from "../../../../src/features/hooks/domain/detect.js";
import { applyInitProposal } from "../../../../src/features/init/domain/apply-proposal.js";
import { renderInitFailure } from "../../../../src/features/init/domain/presentation.js";
import {
  activateTrackedHooks,
  installTrackedHooks,
} from "../../../../src/features/init/domain/tracked-hooks.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

afterEach(() => vi.unstubAllEnvs());

async function failure(attempt: Promise<unknown>): Promise<string> {
  return renderInitFailure(await attempt.catch((error: unknown) => error));
}

describe("where setup puts hooks", () => {
  it("expands ~ in core.hooksPath instead of creating a ~ folder", async () => {
    const repo = await createGitRepository();
    await repo.git(["config", "core.hooksPath", "~/githooks"]);
    const integration = await detectHookIntegration(repo.root, "auto");
    expect(integration).toMatchObject({
      hook: "none",
      activation: {
        status: "pending",
        message: expect.stringContaining("No commit hook was installed"),
        remediation: expect.stringContaining("core.hooksPath"),
      },
    });
    expect(integration.change).toBeUndefined();
  });

  it("uses Git's own hooks folder when core.hooksPath names it", async () => {
    const repo = await createGitRepository();
    await repo.git(["config", "core.hooksPath", ".git/hooks"]);
    const integration = await detectHookIntegration(repo.root, "auto");
    expect(integration.hook).toBe("raw");
    expect(integration.activation.status).toBe("active");
  });

  it("creates Git's hooks folder when it is missing", async () => {
    const repo = await createGitRepository();
    await rm(join(repo.root, ".git/hooks"), { recursive: true, force: true });
    const integration = await detectHookIntegration(repo.root, "auto");
    expect(integration.hook).toBe("raw");
    await applyInitProposal({
      repositoryRoot: repo.root,
      profile: "recommended",
      hook: integration.hook,
      hookActivation: integration.activation,
      detectedEnvironments: [],
      recommendedChecks: [],
      vulnerabilityScanningAvailable: false,
      osvUnavailable: "block",
      networkChecks: [],
      limitations: [],
      files: [integration.change!, ...integration.changes!],
    });
    expect(await repo.read(".git/hooks/pre-commit")).toContain("zedbee scan");
  });

  it("edits the project's script when Husky lives in a subfolder", async () => {
    const repo = await createGitRepository();
    await repo.git(["config", "core.hooksPath", "web/.husky/_"]);
    await repo.write("web/.husky/pre-commit", "echo project\n");
    const integration = await detectHookIntegration(repo.root, "auto");
    expect(integration.hook).toBe("custom");
    expect(
      [integration.change!, ...integration.changes!].map(
        ({ relativePath }) => relativePath,
      ),
    ).toEqual(["web/.husky/pre-commit", "web/.husky/pre-merge-commit"]);
    expect(integration.change!.after).toContain("zedbee scan");
    expect(integration.activation).toMatchObject({
      status: "pending",
      remediation: expect.stringContaining("Husky setup"),
    });

    for (const name of ["pre-commit", "pre-merge-commit"]) {
      const file = `web/.husky/_/${name}`;
      await repo.write(file, '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
      await chmod(join(repo.root, file), 0o755);
    }
    const installed = await detectHookIntegration(repo.root, "auto");
    expect(installed.activation.status).toBe("active");
  });

  it("still reports no hook as a choice when the user asked for none", async () => {
    const repo = await createGitRepository();
    const { activation } = await detectHookIntegration(repo.root, "none");
    expect(activation.status).toBe("not-requested");
  });
});

describe("refusals say why", () => {
  it("names a hook that is not a shell script", async () => {
    const repo = await createGitRepository();
    await repo.write(".git/hooks/pre-commit", "#!/usr/bin/env node\n1;\n");
    expect(await failure(detectHookIntegration(repo.root, "auto"))).toContain(
      "cannot safely edit a non-shell Git hook",
    );
  });
});

describe("zedbee hooks install from a subfolder", () => {
  it("activates the hooks the repository tracks", async () => {
    vi.stubEnv("CI", "");
    const repo = await createGitRepository();
    await installTrackedHooks(repo.root);
    await repo.git(["add", "-f", ".husky/_"]);
    await repo.git(["config", "--unset", "core.hooksPath"]);
    await mkdir(join(repo.root, "web"));
    expect(await activateTrackedHooks(join(repo.root, "web"), () => {})).toBe(
      0,
    );
    expect((await repo.git(["config", "core.hooksPath"])).stdout).toBe(
      ".husky/_",
    );
  });

  it("leaves a repository that does not track them alone", async () => {
    vi.stubEnv("CI", "");
    const repo = await createGitRepository();
    await mkdir(join(repo.root, "web"));
    await activateTrackedHooks(join(repo.root, "web"), () => {});
    const { stdout } = await repo.git(["config", "--list", "--local"]);
    expect(stdout.toLowerCase()).not.toContain("hookspath");
  });
});
