import { cp, mkdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { executeInitCommand } from "../../../../src/features/init/cli/command.js";
import { applyInitProposal } from "../../../../src/features/init/domain/apply-proposal.js";
import { initFileChange } from "../../../../src/shared/file-change.js";
import type { InitProposal } from "../../../../src/features/init/contract/types.js";
import { createGitRepository } from "../../../helpers/git-repository.js";
import { packageRoot, terminal, dependencies } from "./command-fixture.js";

describe("executeInitCommand", () => {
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
});
