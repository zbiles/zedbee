import { spawn } from "node:child_process";
import { parse } from "node:path";
import { expect, it, vi } from "vitest";
import { ServiceUnavailableError } from "../../../../src/core/platform/service-unavailable.js";
import { startCandidate } from "../../../../src/features/service/data/client-startup.js";

vi.mock("node:child_process", { spy: true });

it("starts where a reinstall cannot remove its folder", async () => {
  const location = {
    key: "key",
    entry: "/missing/entry.js",
    directory: "/missing",
  };
  await expect(
    startCandidate(location, Promise.reject(new Error("No identity")), 1),
  ).rejects.toThrow(ServiceUnavailableError);
  expect(vi.mocked(spawn).mock.calls[0]?.[2]).toMatchObject({
    cwd: parse(process.execPath).root,
  });
});
