import { parse } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const spawn = vi.hoisted(() => vi.fn(() => ({ on: vi.fn(), unref: vi.fn() })));
vi.mock("node:child_process", () => ({ spawn }));

const { launchBackgroundNode } =
  await import("../../../src/core/platform/background-node.js");

describe("launchBackgroundNode", () => {
  it("starts where neither the caller nor a reinstall can remove its folder", () => {
    const entry = new URL("./worker.js", import.meta.url);
    const path = fileURLToPath(entry);

    launchBackgroundNode(entry, { HOME: "/home/user" });

    expect(spawn).toHaveBeenCalledWith(
      process.execPath,
      [path],
      expect.objectContaining({
        cwd: parse(path).root,
        detached: true,
        stdio: "ignore",
        env: { HOME: "/home/user" },
      }),
    );
  });
});
