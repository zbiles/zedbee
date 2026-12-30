import { afterEach, beforeEach, vi } from "vitest";

/**
 * Turns terminal color on for every test in the file. Color support is read
 * when modules load, so tests must import the screens they render themselves.
 */
export function forceColorInEachTest(): void {
  const original = process.env.FORCE_COLOR;
  beforeEach(() => {
    process.env.FORCE_COLOR = "3";
    vi.resetModules();
  });
  afterEach(() => {
    if (original === undefined) delete process.env.FORCE_COLOR;
    else process.env.FORCE_COLOR = original;
    vi.resetModules();
  });
}
