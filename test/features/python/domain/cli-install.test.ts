import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

describe("Python CLI", () => {
  it("advertises project opt-in and offline scans", () => {
    const result = spawnSync(
      process.execPath,
      ["dist/cli.js", "python", "install", "--help"],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/project/i);
    expect(result.stdout).toMatch(/offline/i);
  });
});
