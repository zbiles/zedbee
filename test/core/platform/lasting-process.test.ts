import { describe, expect, it } from "vitest";
import { withoutRelativePreloads } from "../../../src/core/platform/lasting-process.js";

describe("withoutRelativePreloads", () => {
  it.each([
    ["-r dotenv/config", ""],
    [
      "--require ./setup.cjs --max-old-space-size=4096",
      "--max-old-space-size=4096",
    ],
    ["--max-old-space-size=4096 --import=tsx", "--max-old-space-size=4096"],
    ["--loader ts-node/esm --no-warnings", "--no-warnings"],
    ['--require "./my setup.cjs" --no-warnings', "--no-warnings"],
  ])(
    "drops what only the project folder can resolve from %s",
    (given, kept) => {
      expect(withoutRelativePreloads(given)).toBe(kept);
    },
  );

  it.each([
    "",
    "--max-old-space-size=4096",
    "--require /app/.pnp.cjs --experimental-loader file:///app/.pnp.loader.mjs",
    '--require "/Applications/Code Editor/boot.js" --no-warnings',
    String.raw`--require "/with \"quotes\"/boot.js"`,
    "--import=data:text/javascript,0",
  ])("keeps %s", (given) => {
    expect(withoutRelativePreloads(given)).toBe(given);
  });
});
