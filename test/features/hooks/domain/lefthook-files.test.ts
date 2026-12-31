import {
  hasZedbeeLefthookConfig,
  updateLefthookConfig,
} from "../../../../src/features/hooks/domain/managers/lefthook.js";
import { realpath } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { detectHookIntegration } from "../../../../src/features/hooks/domain/detect.js";
import { inspectHookState } from "../../../../src/features/hooks/domain/hook-state.js";
import { validateChange } from "../../../../src/features/init/data/change-targets.js";
import { renderInitFailure } from "../../../../src/features/init/domain/presentation.js";
import { createGitRepository } from "../../../helpers/git-repository.js";

const YAML = "pre-commit:\n  commands:\n    lint:\n      run: npm run lint\n";
const TOML = '[pre-commit.commands.lint]\nrun = "npm run lint"\n';

describe("Lefthook configuration files", () => {
  it.each([
    "lefthook.yml",
    "lefthook.yaml",
    ".lefthook.yml",
    ".lefthook.yaml",
    ".config/lefthook.yml",
    ".config/lefthook.yaml",
  ])("adds the scan to an existing %s", async (path) => {
    const repo = await createGitRepository();
    await repo.write(path, YAML);
    const { hook, change } = await detectHookIntegration(repo.root, "auto");
    expect(hook).toBe("lefthook");
    expect(change?.relativePath).toBe(path);
    expect(change?.after).toContain("npm run lint");
    expect(change?.after).toContain("zedbee scan");
    await expect(validateChange(repo.root, change!)).resolves.toMatchObject({
      before: YAML,
    });
  });

  it("adds the scan to a hook that lists jobs, and only once", () => {
    const before = "pre-commit:\n  jobs:\n    - run: npm run lint\n";
    const after = updateLefthookConfig(before, "npx zedbee scan");
    expect(after).toBe(
      "pre-commit:\n  jobs:\n    - run: npm run lint\n    - name: zedbee\n      run: npx zedbee scan\n",
    );
    expect(updateLefthookConfig(after, "npx zedbee scan")).toBe(after);
  });

  it("recognizes a scan inside a group of jobs", () => {
    const before =
      "pre-commit:\n  jobs:\n    - group:\n        jobs:\n          - run: npx zedbee scan\n";
    expect(hasZedbeeLefthookConfig(before)).toBe(true);
    expect(updateLefthookConfig(before, "npx zedbee scan")).not.toContain(
      "commands",
    );
  });

  it("writes a new file one setting per line", () => {
    expect(updateLefthookConfig(null, "npx zedbee scan")).toBe(
      "pre-commit:\n  commands:\n    zedbee:\n      run: npx zedbee scan\n",
    );
  });

  it.each([
    ["lefthook.toml", TOML],
    [".lefthook.json", "{}"],
    [".config/lefthook.jsonc", "// hooks\n{}"],
  ])(
    "explains what to add to %s instead of creating a second file",
    async (path, contents) => {
      const repo = await createGitRepository();
      await repo.write(path, contents);
      await repo.write(
        "package.json",
        '{"devDependencies":{"lefthook":"2.0.0"}}',
      );
      const error = await detectHookIntegration(repo.root, "auto").catch(
        (reason: unknown) => reason,
      );
      const message = renderInitFailure(error);
      expect(message).toContain(`this repository uses ${path}`);
      expect(message).toContain("zedbee scan --hook-invocation --merge");
    },
  );

  it("accepts a TOML file that already runs the scan", async () => {
    const repo = await createGitRepository();
    const command = 'run = "npx --no-install zedbee scan --hook-invocation"';
    await repo.write(
      "lefthook.toml",
      `${TOML}\n[pre-commit.commands.zedbee]\n${command}\n`,
    );
    const integration = await detectHookIntegration(repo.root, "auto");
    expect(integration.hook).toBe("lefthook");
    expect(integration.change).toBeUndefined();
    expect(
      (await inspectHookState(await realpath(repo.root), false)).message,
    ).toContain("configured but is not active");
  });

  it("does not count a commented scan in a TOML file", async () => {
    const repo = await createGitRepository();
    await repo.write("lefthook.toml", `${TOML}# run = "zedbee scan"\n`);
    await expect(detectHookIntegration(repo.root, "auto")).rejects.toThrow(
      "lefthook.toml",
    );
  });
});
