import { afterEach, expect, it, vi } from "vitest";
import { hooksPathValue } from "#src/features/hooks/index.js";
import { installTrackedHooks } from "#src/features/init/domain/tracked-hooks.js";
import { createGitRepository } from "#test/helpers/git-repository.js";

afterEach(() => vi.unstubAllEnvs());

it.each([
  ["on a CI machine", "true", undefined, null],
  ["when Husky is turned off", "", "0", null],
  ["otherwise", "", undefined, ".husky/_"],
])("sets up hooks after an install %s", async (_when, ci, husky, expected) => {
  const { root } = await createGitRepository();
  vi.stubEnv("CI", ci);
  vi.stubEnv("HUSKY", husky);
  await installTrackedHooks(root);
  expect(await hooksPathValue(root)).toBe(expected);
});
