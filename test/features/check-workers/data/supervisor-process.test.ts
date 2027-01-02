import { spawn } from "node:child_process";
import { parse } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { spawnSupervisor } from "../../../../src/features/check-workers/data/supervisor-process.js";

vi.mock("node:child_process", { spy: true });

it("starts where a reinstall cannot remove its folder", () => {
  const supervisor = spawnSupervisor();
  supervisor.kill();
  expect(vi.mocked(spawn).mock.calls[0]?.[2]).toMatchObject({
    cwd: parse(process.execPath).root,
  });
});

it("does not preload a module that only the project folder has", () => {
  vi.stubEnv("NODE_OPTIONS", "-r dotenv/config --max-old-space-size=4096");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const supervisor = spawnSupervisor();
  supervisor.kill();
  expect(vi.mocked(spawn).mock.lastCall?.[2].env?.NODE_OPTIONS).toBe(
    "--max-old-space-size=4096",
  );
});
