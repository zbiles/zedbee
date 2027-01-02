import { rm } from "node:fs/promises";
import { afterEach } from "vitest";

/**
 * A list for the paths a test file creates. Everything pushed to it is removed
 * after each test. Call it once, at the top level of a file.
 */
export function removedAfterEach(): string[] {
  const paths: string[] = [];
  afterEach(async () => {
    await Promise.all(
      paths.splice(0).map((path) =>
        rm(path, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 50,
        }),
      ),
    );
  });
  return paths;
}
