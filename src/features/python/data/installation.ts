import { isFileNotFound } from "../../../shared/path-errors.js";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { LIMITS } from "../../../shared/settings/limits.js";
import { discoverCompanion } from "./legacy-companion.js";
import pins from "./pins.json" with { type: "json" };
import { readRegularFile } from "../../../shared/read-regular-file.js";
import { currentRuntimeTarget, type RuntimeTarget } from "./runtime-assets.js";
import { downloadRuntime } from "./runtime-download.js";
import {
  stageVerifiedRuntime,
  type PythonInstallation,
} from "./staged-runtime.js";

const runGit = promisify(execFile);

/** Shared by every worktree, so enabling Python once covers new ones. */
async function runtimeDirectory(root: string): Promise<string> {
  const { stdout } = await runGit(
    "git",
    ["-C", root, "rev-parse", "--git-common-dir"],
    {
      timeout: LIMITS.python.probeMs,
      maxBuffer: LIMITS.python.probeOutputBytes,
    },
  );
  return join(resolve(root, stdout.trim()), "zedbee", "python");
}

/** Discover only local verified files; this function never performs network access. */
export async function discoverPythonInstallation(
  root: string,
): Promise<PythonInstallation> {
  let directory: string;
  try {
    directory = await runtimeDirectory(root);
  } catch {
    return discoverCompanion(root);
  }
  let generation: string;
  try {
    generation = (
      await readRegularFile(join(directory, "enabled"), 128)
    ).toString("utf8");
  } catch (error) {
    if (isFileNotFound(error)) return discoverCompanion(root);
    return {
      status: "broken",
      reason: "Python runtime is unreadable. Run zedbee python install.",
    };
  }
  if (!/^[0-9a-f-]{36}$/.test(generation))
    return {
      status: "broken",
      reason:
        "Python runtime activation is invalid. Run zedbee python install.",
    };
  try {
    const target = currentRuntimeTarget();
    return await stageVerifiedRuntime(
      target,
      join(directory, generation, target.asset),
      join(directory, generation, pins.parserAsset),
    );
  } catch {
    return {
      status: "broken",
      reason:
        "The Python runtime is missing, incompatible, or failed its integrity check. Run zedbee python install to repair it.",
    };
  }
}

/** Stage the files under a new generation, then switch to it atomically. */
async function activateRuntime(runtime: {
  readonly directory: string;
  readonly target: RuntimeTarget;
  readonly parser: Buffer;
  readonly binary: Buffer;
}): Promise<void> {
  const { directory, target, parser, binary } = runtime;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const generation = randomUUID();
  const staged = join(directory, generation);
  const marker = join(directory, `.enabled.${generation}.tmp`);
  let activated = false;
  try {
    await mkdir(staged, { mode: 0o700 });
    await writeFile(join(staged, pins.parserAsset), parser, {
      mode: 0o600,
      flag: "wx",
    });
    await writeFile(join(staged, target.asset), binary, {
      mode: 0o600,
      flag: "wx",
    });
    await writeFile(marker, generation, { mode: 0o600, flag: "wx" });
    await rename(marker, join(directory, "enabled"));
    activated = true;
  } finally {
    await rm(marker, { force: true });
    if (!activated) await rm(staged, { recursive: true, force: true });
  }
}

/** Explicit project opt-in; fetches only pinned release assets. */
export async function installPythonRuntime(
  root: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const target = currentRuntimeTarget();
  const directory = await runtimeDirectory(root);
  // A valid activated runtime remains usable across CLI versions and offline.
  const existing = await discoverPythonInstallation(root);
  if (existing.status === "available") {
    await existing.cleanup();
    // Legacy companions do not count as project opt-in.
    try {
      await readRegularFile(join(directory, "enabled"), 128);
      return;
    } catch {
      /* migrate on explicit install */
    }
  }
  const [parser, binary] = await downloadRuntime(target, fetcher);
  await activateRuntime({ directory, target, parser, binary });
}
