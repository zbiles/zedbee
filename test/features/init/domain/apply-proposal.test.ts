import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inspectRepository } from "#src/core/project/inspect-repository.js";
import type {
  ApplyInitDependencies,
  InitProposal,
} from "#src/features/init/contract/types.js";
import { applyInitProposal } from "#src/features/init/domain/apply-proposal.js";
import { createInitProposal } from "#src/features/init/domain/proposal.js";
import { initFileChange } from "#src/shared/file-change.js";
import { createGitRepository } from "#test/helpers/git-repository.js";

const UNSAFE = /unsafe initialization target/u;
const STALE_HOOKS = /core\.hooksPath changed after the preview/u;
const CONFIG = initFileChange(".zedbeerc.jsonc", null, "{}\n", 0o644);
const HUSKY_HOOK = ".husky/pre-commit";

async function repositoryWith(files: Readonly<Record<string, string>> = {}) {
  const repository = await createGitRepository();
  for (const [path, contents] of Object.entries(files))
    await repository.write(path, contents);
  const root = await realpath(repository.root);
  const base = createInitProposal(await inspectRepository(repository.root), {
    repositoryRoot: repository.root,
    profile: "recommended",
    hook: "none",
  });
  return {
    repository,
    at: (path: string) => join(root, path),
    apply: (
      changes: Partial<InitProposal>,
      dependencies?: ApplyInitDependencies,
    ) => applyInitProposal({ ...base, files: [], ...changes }, dependencies),
  };
}

/** Notes each file that init is about to write. */
function recordWrites() {
  const written: string[] = [];
  const beforeWrite: NonNullable<ApplyInitDependencies["beforeWrite"]> = (
    _index,
    { relativePath },
  ) => {
    written.push(relativePath);
    return Promise.resolve();
  };
  return { written, beforeWrite };
}

describe("files init refuses to write", () => {
  it("refuses a file that setup never writes", async () => {
    const { apply, at } = await repositoryWith();
    const files = [initFileChange("src/index.js", null, "x\n", 0o644)];
    await expect(apply({ files })).rejects.toThrow(UNSAFE);
    await expect(lstat(at("src"))).rejects.toThrow("ENOENT");
  });

  it("refuses the same file twice", async () => {
    const { apply, at } = await repositoryWith();
    await expect(apply({ files: [CONFIG, CONFIG] })).rejects.toThrow(UNSAFE);
    await expect(lstat(at(".zedbeerc.jsonc"))).rejects.toThrow("ENOENT");
  });

  it("refuses a folder that is a link before writing anything", async () => {
    const { apply, at } = await repositoryWith();
    await mkdir(at("elsewhere"));
    await symlink(at("elsewhere"), at(".husky"));
    const files = [initFileChange(HUSKY_HOOK, null, "x\n", 0o755)];
    const { written, beforeWrite } = recordWrites();
    await expect(apply({ files }, { beforeWrite })).rejects.toThrow(UNSAFE);
    expect(written).toEqual([]);
    expect(await readdir(at("elsewhere"))).toEqual([]);
  });

  it.each([
    ["in a folder Git no longer uses", "hooks/pre-commit", "old/pre-commit"],
    ["previewed under another name", "old/pre-commit", "hooks/pre-commit"],
    ["that Swarm never sets up", "hooks/pre-push", "hooks/pre-push"],
  ])("refuses a custom hook %s", async (_why, relativePath, location) => {
    const { apply, at, repository } = await repositoryWith({
      "hooks/pre-commit": "x\n",
      "hooks/pre-push": "x\n",
      "old/pre-commit": "x\n",
    });
    await repository.git(["config", "core.hooksPath", "hooks"]);
    const target = { relativePath, absolutePath: at(location) };
    const files = [initFileChange(target, "x\n", "new\n", 0o755)];
    await expect(apply({ files })).rejects.toThrow(UNSAFE);
    expect(await readFile(at(location), "utf8")).toBe("x\n");
  });
});

describe("Git's hooks folder", () => {
  const hooksPathChange = { before: null, after: ".husky/_" } as const;

  it("is checked before any file is written", async () => {
    const { apply, repository } = await repositoryWith();
    await repository.git(["config", "core.hooksPath", "mine"]);
    const { written, beforeWrite } = recordWrites();
    const attempt = apply(
      { files: [CONFIG], hooksPathChange },
      { beforeWrite },
    );
    await expect(attempt).rejects.toThrow(STALE_HOOKS);
    expect(written).toEqual([]);
  });

  it("is kept when it changes while files are being written", async () => {
    const { apply, at, repository } = await repositoryWith();
    const attempt = apply(
      { files: [CONFIG], hooksPathChange },
      {
        beforeWrite: async () => {
          await repository.git(["config", "core.hooksPath", "mine"]);
        },
      },
    );
    await expect(attempt).rejects.toThrow(STALE_HOOKS);
    const { stdout } = await repository.git(["config", "core.hooksPath"]);
    expect(stdout.trim()).toBe("mine");
    await expect(lstat(at(".zedbeerc.jsonc"))).rejects.toThrow("ENOENT");
  });
});

it.skipIf(process.platform === "win32")(
  "gives a file its own permissions back when it undoes a write",
  async () => {
    const { apply, at } = await repositoryWith({ [HUSKY_HOOK]: "old\n" });
    await chmod(at(HUSKY_HOOK), 0o750);
    const attempt = apply(
      {
        files: [initFileChange(HUSKY_HOOK, "old\n", "new\n", 0o755), CONFIG],
      },
      {
        beforeWrite: async (index) => {
          if (index === 1) await writeFile(at(".zedbeerc.jsonc"), "mine\n");
        },
      },
    );
    await expect(attempt).rejects.toThrow(/was rolled back/u);
    expect(await readFile(at(HUSKY_HOOK), "utf8")).toBe("old\n");
    expect((await lstat(at(HUSKY_HOOK))).mode & 0o777).toBe(0o750);
  },
);
