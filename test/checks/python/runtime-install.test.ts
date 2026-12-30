import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ZEDBEE_VERSION } from "../../../src/shared/package-version.js";

vi.mock("../../../src/checks/python/pins.json", () => ({
  default: {
    parserAsset: "zedbee-python-parser.js",
    parserSha256:
      "9601deb9221e57f5f33ce2cd4ae92cf97eba12e3f4fab730cff37b343f44e8c8",
    targets: [
      {
        os: process.platform,
        cpu: process.arch,
        asset: "test-ruff",
        binarySha256:
          "1f614b7a4a9931ec23e09ffb57bb851cd226b4929cfee54736e5f3c67d721ac1",
      },
    ],
  },
}));
import {
  discoverPythonInstallation,
  installPythonRuntime,
} from "../../../src/checks/python/installation.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
async function project() {
  const root = await mkdtemp(join(tmpdir(), "zedbee-runtime-"));
  roots.push(root);
  expect(spawnSync("git", ["init", "-q", root]).status).toBe(0);
  return root;
}
const transport: typeof fetch = async (input) => {
  const url = String(input);
  if (
    url ===
    `https://github.com/zbiles/zedbee/releases/download/v${ZEDBEE_VERSION}/zedbee-python-parser.js`
  )
    return new Response("fixture parser");
  if (
    url ===
    `https://github.com/zbiles/zedbee/releases/download/v${ZEDBEE_VERSION}/test-ruff`
  )
    return new Response("fixture ruff");
  return new Response("unknown", { status: 404 });
};

describe("runtime installation", () => {
  it("supports concurrent installs, verified offline discovery and offline reinstall", async () => {
    const root = await project();
    await Promise.all([
      installPythonRuntime(root, transport),
      installPythonRuntime(root, transport),
    ]);
    const result = await discoverPythonInstallation(root);
    expect(result.status).toBe("available");
    if (result.status !== "available") throw new Error("runtime unavailable");
    expect(await readFile(result.executable, "utf8")).toBe("fixture ruff");
    await result.cleanup();
    await installPythonRuntime(root, async () => {
      throw new Error("offline");
    });
  });
  it("enables a clone's other worktrees at the same time", async () => {
    const root = await project();
    const git = (...args: string[]) =>
      spawnSync(
        "git",
        ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
        { cwd: root },
      ).status;
    expect(git("commit", "-q", "--allow-empty", "-m", "start")).toBe(0);
    const worktree = join(root, "new-worktree");
    expect(git("worktree", "add", "-q", "--detach", worktree)).toBe(0);
    await installPythonRuntime(root, transport);
    const result = await discoverPythonInstallation(worktree);
    expect(result.status).toBe("available");
    if (result.status === "available") await result.cleanup();
  });
  it("detects tampering and repairs it on retry", async () => {
    const root = await project();
    await installPythonRuntime(root, transport);
    await writeFile(
      join(
        root,
        ".git",
        "zedbee",
        "python",
        (
          await readFile(
            join(root, ".git", "zedbee", "python", "enabled"),
            "utf8",
          )
        ).trim(),
        "test-ruff",
      ),
      "tampered",
    );
    expect((await discoverPythonInstallation(root)).status).toBe("broken");
    await expect(
      installPythonRuntime(root, async () => new Response("bad")),
    ).rejects.toThrow(/integrity/i);
    expect((await discoverPythonInstallation(root)).status).toBe("broken");
    await installPythonRuntime(root, transport);
    const result = await discoverPythonInstallation(root);
    expect(result.status).toBe("available");
    if (result.status === "available") await result.cleanup();
  });
});
