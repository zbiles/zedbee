import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import pins from "../../../src/checks/python/pins.json" with { type: "json" };
import { discoverPythonInstallation } from "../../../src/checks/python/installation.js";

const roots: string[] = [];
async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-python-test-"));
  roots.push(root);
  return root;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});
describe("optional Python installation", () => {
  it("is absent when the companion is not installed", async () => {
    expect(await discoverPythonInstallation(await project())).toEqual({
      status: "absent",
    });
  });
  it("reports a declared but missing companion as broken", async () => {
    const root = await project();
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ devDependencies: { "zedbee-python": "0.1.0-beta.23" } }),
    );
    expect((await discoverPythonInstallation(root)).status).toBe("broken");
  });
  it("reports a corrupt native executable as broken", async () => {
    const root = await project();
    const companion = join(root, "node_modules", "zedbee-python");
    const native = join(
      root,
      "node_modules",
      `zedbee-python-${process.platform}-${process.arch}`,
    );
    await mkdir(companion, { recursive: true });
    await mkdir(native, { recursive: true });
    await writeFile(
      join(companion, "package.json"),
      JSON.stringify({ name: "zedbee-python", version: "0.1.0-beta.23" }),
    );
    await writeFile(
      join(native, "package.json"),
      JSON.stringify({
        name: `zedbee-python-${process.platform}-${process.arch}`,
        version: "0.1.0-beta.23",
      }),
    );
    await writeFile(
      join(native, process.platform === "win32" ? "ruff.exe" : "ruff"),
      "not ruff",
    );
    const result = await discoverPythonInstallation(root);
    expect(result.status).toBe("broken");
    if (result.status === "broken") expect(result.reason).toMatch(/integrity/);
  });
  it.skipIf(process.platform === "win32")(
    "rejects a FIFO executable without blocking",
    async () => {
      const root = await project();
      const companion = join(root, "node_modules", "zedbee-python");
      const native = join(
        root,
        "node_modules",
        `zedbee-python-${process.platform}-${process.arch}`,
      );
      await mkdir(companion, { recursive: true });
      await mkdir(native, { recursive: true });
      await writeFile(join(companion, "package.json"), "{}");
      await writeFile(join(native, "package.json"), "{}");
      expect(spawnSync("mkfifo", [join(native, "ruff")]).status).toBe(0);
      expect((await discoverPythonInstallation(root)).status).toBe("broken");
    },
  );
  it.skipIf(process.platform === "win32")(
    "rejects a symlinked executable",
    async () => {
      const root = await project();
      const companion = join(root, "node_modules", "zedbee-python");
      const native = join(
        root,
        "node_modules",
        `zedbee-python-${process.platform}-${process.arch}`,
      );
      await mkdir(companion, { recursive: true });
      await mkdir(native, { recursive: true });
      await writeFile(join(companion, "package.json"), "{}");
      await writeFile(join(native, "package.json"), "{}");
      await symlink("/dev/null", join(native, "ruff"));
      expect((await discoverPythonInstallation(root)).status).toBe("broken");
    },
  );
  it("reports a companion without its native dependency as broken", async () => {
    const root = await project();
    const companion = join(root, "node_modules", "zedbee-python");
    await mkdir(companion, { recursive: true });
    await writeFile(
      join(companion, "package.json"),
      JSON.stringify({ name: "zedbee-python", version: "0.1.0-beta.23" }),
    );
    expect((await discoverPythonInstallation(root)).status).toBe("broken");
  });
});

describe("release integrity pins", () => {
  it("refuses to pack a modified upstream archive", async () => {
    const root = await project();
    await writeFile(join(root, "ruff-aarch64-apple-darwin.tar.gz"), "modified");
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL(
            "../../../scripts/pack-python-companion.mjs",
            import.meta.url,
          ),
        ),
        root,
        join(root, "out"),
      ],
      { encoding: "utf8" },
    );
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Integrity check failed");
  });
});

describe("project Python runtime", () => {
  it("leaves a project disabled when a download fails and permits retry", async () => {
    const root = await project();
    expect(spawnSync("git", ["init", "-q", root]).status).toBe(0);
    const { installPythonRuntime } =
      await import("../../../src/checks/python/installation.js");
    await expect(
      installPythonRuntime(
        root,
        async () => new Response("bad", { status: 503 }),
      ),
    ).rejects.toThrow();
    expect((await discoverPythonInstallation(root)).status).toBe("absent");
    await expect(
      installPythonRuntime(root, async () => new Response("bad")),
    ).rejects.toThrow(/integrity/i);
    expect((await discoverPythonInstallation(root)).status).toBe("absent");
  });
  it("reports a partial runtime as broken", async () => {
    const root = await project();
    expect(spawnSync("git", ["init", "-q", root]).status).toBe(0);
    await mkdir(join(root, ".git", "zedbee", "python"), {
      recursive: true,
    });
    expect((await discoverPythonInstallation(root)).status).toBe("absent");
    await writeFile(
      join(root, ".git", "zedbee", "python", "enabled"),
      "broken",
    );
    expect((await discoverPythonInstallation(root)).status).toBe("broken");
  });
});

it("maps all supported platforms to distinct release assets", () => {
  expect(pins.targets.map(({ os, cpu, asset }) => [os, cpu, asset])).toEqual([
    ["darwin", "arm64", "zedbee-python-ruff-darwin-arm64"],
    ["darwin", "x64", "zedbee-python-ruff-darwin-x64"],
    ["linux", "arm64", "zedbee-python-ruff-linux-arm64"],
    ["linux", "x64", "zedbee-python-ruff-linux-x64"],
    ["win32", "arm64", "zedbee-python-ruff-win32-arm64.exe"],
    ["win32", "x64", "zedbee-python-ruff-win32-x64.exe"],
  ]);
});
