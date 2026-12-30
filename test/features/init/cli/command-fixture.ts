import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { InitCommandDependencies } from "../../../../src/features/init/cli/run.js";
import { inspectRepository } from "../../../../src/core/project/inspect-repository.js";
import { removedAfterEach } from "../../../helpers/removed-after-each.js";
import {
  captureCommandIO,
  type CapturedCommandIO,
} from "../../../helpers/command-io.js";

export function packageRoot(): string {
  return fileURLToPath(new URL("../../../..", import.meta.url));
}

export const roots = removedAfterEach();

export function terminal(tty = false): CapturedCommandIO {
  return captureCommandIO({ stdinIsTTY: tty, stdoutIsTTY: tty });
}

export async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-init-command-"));
  roots.push(root);
  await writeFile(
    join(root, "package.json"),
    `${JSON.stringify({
      name: "fixture",
      dependencies: { typescript: "6.0.0" },
    })}\n`,
  );
  await writeFile(join(root, "index.ts"), "export const value: number = 1;\n");
  return root;
}

export function dependencies(root: string): InitCommandDependencies {
  return {
    resolveHookCommand: async () =>
      "npx --no-install zedbee scan --hook-invocation",
    resolveRepositoryRoot: async () => root,
    inspect: inspectRepository,
    confirm: async () => false,
  };
}
