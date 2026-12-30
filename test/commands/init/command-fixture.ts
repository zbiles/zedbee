import type { CommandIO } from "../../../src/commands/shared/command-io.js";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { InitCommandDependencies } from "../../../src/commands/init/run.js";
import { inspectRepository } from "../../../src/project/inspect-repository.js";

export function packageRoot(): string {
  return fileURLToPath(new URL("../../..", import.meta.url));
}

export const roots: string[] = [];

export function terminal(
  tty = false,
): CommandIO & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    stdinIsTTY: tty,
    stdoutIsTTY: tty,
    width: 80,
    env: {},
    stdout,
    stderr,
    writeStdout: (value) => stdout.push(value),
    writeStderr: (value) => stderr.push(value),
  };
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
