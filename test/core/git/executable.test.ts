import { chmod, mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveGitCommand } from "../../../src/core/git/executable.js";
import { createGitRepository } from "../../helpers/git-repository.js";
import { removedAfterEach } from "../../helpers/removed-after-each.js";

const folders = removedAfterEach();

afterEach(() => vi.unstubAllEnvs());

async function temporaryFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "zedbee-developer-"));
  folders.push(folder);
  return folder;
}

async function developerFolder(parent: string): Promise<string> {
  const folder = join(await realpath(parent), "Developer");
  await mkdir(join(folder, "usr/bin"), { recursive: true });
  await writeFile(join(folder, "usr/bin/git"), "#!/bin/sh\n");
  await chmod(join(folder, "usr/bin/git"), 0o755);
  return folder;
}

describe.runIf(process.platform === "darwin")("Apple's Git launcher", () => {
  async function resolvedWith(folder: string, root?: string) {
    vi.stubEnv("PATH", "/usr/bin:/bin");
    vi.stubEnv("DEVELOPER_DIR", folder);
    const repository = root ?? (await createGitRepository()).root;
    return (await resolveGitCommand(repository)).executable;
  }

  it("is skipped for the Git it would start", async () => {
    const folder = await developerFolder(await temporaryFolder());
    expect(await resolvedWith(folder)).toBe(join(folder, "usr/bin/git"));
  });

  it("is kept when the developer tools have no usable Git", async () => {
    const folder = await developerFolder(await temporaryFolder());
    await chmod(join(folder, "usr/bin/git"), 0o644);
    expect(await resolvedWith(folder)).toBe("/usr/bin/git");
    expect(await resolvedWith("/nonexistent")).toBe("/usr/bin/git");
    expect(await resolvedWith("relative")).toBe("/usr/bin/git");
  });

  it("is kept when the developer folder is inside the repository", async () => {
    const { root } = await createGitRepository();
    expect(await resolvedWith(await developerFolder(root), root)).toBe(
      "/usr/bin/git",
    );
  });
});
