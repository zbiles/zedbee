import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../../src/core/configuration/load-config.js";
import {
  loadConfigFromCommit,
  loadConfigFromIndex,
} from "../../../src/core/configuration/git-config.js";
import { GitClient } from "../../../src/core/git/client.js";
import { createGitRepository } from "../../helpers/git-repository.js";
import { createRepositoryRoot } from "./load-config-fixture.js";

describe("loadConfigFromCommit", () => {
  it("uses the strict committed policy despite weaker indexed and working policies", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"thorough"}\n',
    );
    await repository.commitAll("strict target policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"recommended"}\n',
    );

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("thorough");
  });

  it("uses defaults when the target commit has no configuration", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target without configuration");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"thorough"}\n',
    );
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("recommended");
  });

  it("loads a configuration newly added in the supplied target commit", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("base");
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.commitAll("add configuration");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("fast");
  });

  it("loads an explicit repository-local configuration from the target commit", async () => {
    const repository = await createGitRepository();
    await repository.write(
      "config/ci-policy.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.commitAll("explicit policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.write(
      "config/ci-policy.jsonc",
      '{"schemaVersion":2,"profile":"thorough"}\n',
    );

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
      explicitConfigPath: join(repository.root, "config", "ci-policy.jsonc"),
    });

    expect(config.profile).toBe("fast");
  });

  it.skipIf(process.platform === "win32")(
    "treats an explicit magic-looking path as a literal committed filename",
    async () => {
      const repository = await createGitRepository();
      const configName = ":(glob)ci-policy.jsonc";
      await repository.write(
        configName,
        '{"schemaVersion":2,"profile":"thorough"}\n',
      );
      await repository.commitAll("strict magic-name policy");
      const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
      await repository.write(
        configName,
        '{"schemaVersion":2,"profile":"fast"}\n',
      );
      await repository.git(["add", "--", configName]);
      await repository.write(
        configName,
        '{"schemaVersion":2,"profile":"recommended"}\n',
      );

      const config = await loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        explicitConfigPath: join(repository.root, configName),
      });

      expect(config.profile).toBe("thorough");
    },
  );

  it("rejects an unsupported configuration committed in the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write(".zedbeerc.js", "export default {};\n");
    await repository.commitAll("unsupported policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_UNSUPPORTED" });
  });

  it("accepts a regular executable configuration blob from the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      '{"schemaVersion":2,"profile":"fast"}\n',
    );
    await repository.git(["add", "--", ".zedbeerc.jsonc"]);
    await repository.git(["update-index", "--chmod=+x", ".zedbeerc.jsonc"]);
    await repository.git(["commit", "--message", "executable policy"]);
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    const config = await loadConfigFromCommit({
      repositoryRoot: repository.root,
      git: new GitClient(repository.root),
      targetCommit,
    });

    expect(config.profile).toBe("fast");
  });

  it.runIf(process.platform !== "win32")(
    "rejects a symbolic link configuration in the target tree",
    async () => {
      const repository = await createGitRepository();
      await repository.write("actual-policy", '{"schemaVersion":2}\n');
      await symlink("actual-policy", join(repository.root, ".zedbeerc.jsonc"));
      await repository.commitAll("symlink policy");
      const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

      await expect(
        loadConfigFromCommit({
          repositoryRoot: repository.root,
          git: new GitClient(repository.root),
          targetCommit,
        }),
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    },
  );

  it("rejects a submodule configuration entry in the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("base");
    const objectId = (await repository.git(["rev-parse", "HEAD"])).stdout;
    await repository.git([
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${objectId},.zedbeerc.jsonc`,
    ]);
    await repository.git(["commit", "--message", "submodule policy"]);
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects an oversized configuration blob from the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write(
      ".zedbeerc.jsonc",
      `{"schemaVersion":2,"profile":"fast"}${" ".repeat(1024 * 1024)}`,
    );
    await repository.commitAll("oversized policy");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects malformed target-tree output without exposing it", async () => {
    const malformedOutput = "not a tree record secret-value";
    const git = {
      async run() {
        return { stdout: malformedOutput, stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;

    const error = await loadConfigFromCommit({
      repositoryRoot: "/repository",
      git,
      targetCommit: "a".repeat(40),
    }).catch((reason: unknown) => reason);

    expect(error).toMatchObject({ code: "CONFIG_INVALID" });
    expect(String(error)).not.toContain(malformedOutput);
  });

  it.each([
    {
      name: "duplicate terminated records",
      output:
        "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\tpolicy.jsonc\\0" +
        "100644 blob bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\\tpolicy.jsonc\\0",
    },
    {
      name: "a wrong returned path",
      output:
        "100644 blob aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\\tdifferent.jsonc\\0",
    },
    {
      name: "an invalid object ID",
      output: "100644 blob not-an-object-id\\tpolicy.jsonc\\0",
    },
  ])("rejects malformed target-tree output with $name", async ({ output }) => {
    const git = {
      async run() {
        return { stdout: output, stderr: "", exitCode: 0 };
      },
    } as unknown as GitClient;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: "/repository",
        git,
        targetCommit: "a".repeat(40),
        explicitConfigPath: "/repository/policy.jsonc",
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects a missing explicit repository-local configuration", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target without explicit configuration");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        explicitConfigPath: join(repository.root, "config", "missing.jsonc"),
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("rejects explicit external configuration in committed mode", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const externalRoot = await createRepositoryRoot();
    const configPath = join(externalRoot, "external.jsonc");
    await writeFile(configPath, '{"schemaVersion":2,"profile":"fast"}\n');

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        explicitConfigPath: configPath,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("preserves abort errors while reading the target tree", async () => {
    const repository = await createGitRepository();
    await repository.write("value.ts", "export const value = 1;\n");
    await repository.commitAll("target");
    const targetCommit = (await repository.git(["rev-parse", "HEAD"])).stdout;
    const controller = new AbortController();
    controller.abort();

    await expect(
      loadConfigFromCommit({
        repositoryRoot: repository.root,
        git: new GitClient(repository.root),
        targetCommit,
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ code: "GIT_ABORTED" });
  });

  it("uses bounded literal Git tree and blob reads", async () => {
    const calls: Array<{
      args: readonly string[];
      maxOutputBytes: number | undefined;
    }> = [];
    const objectId = "b".repeat(40);
    const git = {
      async run(
        args: readonly string[],
        options: { maxOutputBytes?: number } = {},
      ) {
        calls.push({ args, maxOutputBytes: options.maxOutputBytes });
        if (args[0] === "ls-tree") {
          return {
            stdout: `100644 blob ${objectId}\tsub dir/ci policy.jsonc\0`,
            stderr: "",
            exitCode: 0,
          };
        }
        return {
          stdout: '{"schemaVersion":2,"profile":"fast"}\n',
          stderr: "",
          exitCode: 0,
        };
      },
    } as unknown as GitClient;

    const config = await loadConfigFromCommit({
      repositoryRoot: "/repository",
      git,
      targetCommit: "a".repeat(40),
      explicitConfigPath: "/repository/sub dir/ci policy.jsonc",
    });

    expect(config.profile).toBe("fast");
    expect(calls).toEqual([
      {
        args: [
          "ls-tree",
          "-z",
          "a".repeat(40),
          "--",
          ":(literal)sub dir/ci policy.jsonc",
        ],
        maxOutputBytes: 64 * 1024,
      },
      {
        args: ["cat-file", "blob", objectId],
        maxOutputBytes: 1024 * 1024,
      },
    ]);
  });
});

describe("selected configuration rejects working-copy fallback", () => {
  it("rejects external configuration in both index and commit modes before Git access", async () => {
    const parent = await createRepositoryRoot();
    const root = join(parent, "repo");
    await mkdir(root);
    const external = join(parent, "external.jsonc");
    await writeFile(
      external,
      JSON.stringify({ schemaVersion: 2, profile: "fast" }),
    );
    const git = {
      run() {
        throw new Error("Unexpected Git access");
      },
    } as unknown as GitClient;
    await expect(
      loadConfigFromIndex(root, git, external),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(
      loadConfigFromCommit({
        repositoryRoot: root,
        git,
        targetCommit: "a".repeat(40),
        explicitConfigPath: external,
      }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    // Deliberate working-copy loading remains explicit for setup/diagnostics.
    expect((await loadConfig(root, external)).profile).toBe("fast");
  });
});
