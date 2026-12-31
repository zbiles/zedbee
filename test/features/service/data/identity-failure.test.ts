import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { installedContentIdentity } from "../../../../src/features/service/data/identity.js";

it("keeps the reason an installation could not be read", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "zedbee-identity-")),
  );
  try {
    await expect(installedContentIdentity(root, "dist")).rejects.toMatchObject({
      code: "ANALYZER_SERVICE_UNAVAILABLE",
      cause: { code: "ENOENT", path: join(root, "package.json") },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
