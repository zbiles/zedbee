import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

export async function createRepositoryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-config-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}
