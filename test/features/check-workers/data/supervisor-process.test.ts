import { spawn } from "node:child_process";
import { parse } from "node:path";
import { expect, it, vi } from "vitest";
import { spawnSupervisor } from "../../../../src/features/check-workers/data/supervisor-process.js";

vi.mock("node:child_process", { spy: true });

it("starts where a reinstall cannot remove its folder", () => {
  const supervisor = spawnSupervisor();
  supervisor.kill();
  expect(vi.mocked(spawn).mock.calls[0]?.[2]).toMatchObject({
    cwd: parse(process.execPath).root,
  });
});
