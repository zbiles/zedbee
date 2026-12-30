import { LIMITS } from "../../settings/limits.js";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { constants } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { ZEDBEE_VERSION } from "../../shared/package-version.js";

import pins from "./pins.json" with { type: "json" };

export type PythonInstallation =
  | { status: "absent" }
  | { status: "broken"; reason: string }
  | {
      status: "available";
      executable: string;
      parser: string;
      cleanup: () => Promise<void>;
    };

/** Read an ordinary file through a bounded, nonblocking descriptor. */
async function readRegularFile(path: string, limit: number): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.size > limit) throw new Error("Invalid file");
  const handle = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NONBLOCK ?? 0) |
      (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (
      !stat.isFile() ||
      stat.size > limit ||
      stat.dev !== before.dev ||
      stat.ino !== before.ino
    )
      throw new Error("Invalid file");
    const bytes = Buffer.allocUnsafe(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw new Error("File changed while reading");
    return bytes.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

/** Resolve inert package metadata only; never import or execute project code. */
async function discoverCompanion(
  projectRoot: string,
): Promise<PythonInstallation> {
  const projectRequire = createRequire(
    join(projectRoot, "__zedbee_resolve__.js"),
  );
  const cliRequire = createRequire(import.meta.url);
  let companion: string | undefined;
  for (const resolve of [projectRequire, cliRequire]) {
    try {
      companion = resolve.resolve("zedbee-python/package.json");
      break;
    } catch {
      /* optional */
    }
  }
  if (!companion) {
    try {
      const manifest = JSON.parse(
        (
          await readRegularFile(
            join(projectRoot, "package.json"),
            LIMITS.files.manifestBytes,
          )
        ).toString("utf8"),
      ) as Record<string, unknown>;
      for (const section of [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
      ]) {
        const deps = manifest[section];
        if (
          deps &&
          typeof deps === "object" &&
          Object.hasOwn(deps, "zedbee-python")
        )
          return {
            status: "broken",
            reason:
              "The legacy Python runtime is unavailable. Run zedbee python install.",
          };
      }
    } catch {
      /* no project manifest */
    }
    return { status: "absent" };
  }
  let target: Target;
  try {
    target = currentTarget();
  } catch (error) {
    return {
      status: "broken",
      reason:
        error instanceof Error ? error.message : "Unsupported Python platform.",
    };
  }
  try {
    const companionRequire = createRequire(companion);
    const manifest = companionRequire.resolve(
      `zedbee-python-${target.os}-${target.cpu}/package.json`,
    );
    const executable = join(
      dirname(manifest),
      target.os === "win32" ? "ruff.exe" : "ruff",
    );
    const binaryBytes = await readRegularFile(executable, binaryLimit);
    const parserBytes = await readRegularFile(
      join(dirname(companion), "parser.js"),
      parserLimit,
    );
    verify(binaryBytes, target.binarySha256);
    verify(parserBytes, pins.parserSha256);
    return await handoff(binaryBytes, parserBytes, target);
  } catch {
    return {
      status: "broken",
      reason:
        "The legacy Python runtime is missing, unreadable, or failed its integrity check. Run zedbee python install.",
    };
  }
}

const runGit = promisify(execFile);
const parserAsset = pins.parserAsset;
const binaryAsset = (os: string, cpu: string) =>
  pins.targets.find((target) => target.os === os && target.cpu === cpu)!.asset;
const parserLimit = LIMITS.python.parserBytes;
const binaryLimit = LIMITS.python.runtimeBytes;

type Target = (typeof pins.targets)[number];
function currentTarget(): Target {
  const target = pins.targets.find(
    ({ os, cpu }) => os === process.platform && cpu === process.arch,
  );
  if (!target)
    throw new Error(
      `Python checks do not support ${process.platform}-${process.arch}.`,
    );
  if (process.platform === "linux") {
    const report = process.report?.getReport() as
      { header?: { glibcVersionRuntime?: string } } | undefined;
    if (!report?.header?.glibcVersionRuntime)
      throw new Error(
        "Python checks require GNU libc on Linux; musl is not supported.",
      );
  }
  return target;
}
async function runtimeDirectory(root: string): Promise<string> {
  const { stdout } = await runGit(
    "git",
    ["-C", root, "rev-parse", "--absolute-git-dir"],
    {
      timeout: LIMITS.python.probeMs,
      maxBuffer: LIMITS.python.probeOutputBytes,
    },
  );
  return join(stdout.trim(), "zedbee", "python");
}
function verify(bytes: Buffer, expected: string): void {
  if (createHash("sha256").update(bytes).digest("hex") !== expected)
    throw new Error("Python runtime integrity check failed.");
}
async function handoff(
  binary: Buffer,
  parser: Buffer,
  target: Target,
): Promise<PythonInstallation> {
  const scratch = await mkdtemp(join(tmpdir(), "zedbee-python-"));
  try {
    const executable = join(
      scratch,
      target.os === "win32" ? "ruff.exe" : "ruff",
    );
    await writeFile(executable, binary, { mode: 0o700, flag: "wx" });
    await chmod(executable, 0o700);
    return {
      status: "available",
      executable,
      parser: `data:text/javascript;base64,${parser.toString("base64")}`,
      cleanup: () => rm(scratch, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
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
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return discoverCompanion(root);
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
    const target = currentTarget();
    const binary = await readRegularFile(
      join(directory, generation, target.asset),
      binaryLimit,
    );
    const parser = await readRegularFile(
      join(directory, generation, parserAsset),
      parserLimit,
    );
    verify(binary, target.binarySha256);
    verify(parser, pins.parserSha256);
    return await handoff(binary, parser, target);
  } catch {
    return {
      status: "broken",
      reason:
        "The Python runtime is missing, incompatible, or failed its integrity check. Run zedbee python install to repair it.",
    };
  }
}

async function downloadAsset(
  name: string,
  limit: number,
  expected: string,
  fetcher: typeof fetch,
): Promise<Buffer> {
  const url = `https://github.com/zbiles/zedbee/releases/download/v${ZEDBEE_VERSION}/${name}`;
  const response = await fetcher(url, {
    signal: AbortSignal.timeout(LIMITS.python.downloadMs),
  });
  if (!response.ok || !response.body)
    throw new Error(`Unable to download ${name} (HTTP ${response.status}).`);
  const declared = response.headers.get("content-length");
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
    await response.body.cancel();
    throw new Error(`Python runtime asset ${name} is too large.`);
  }
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit)
        throw new Error(`Python runtime asset ${name} is too large.`);
      parts.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  const bytes = Buffer.concat(parts, size);
  verify(bytes, expected);
  return bytes;
}

/** Explicit project opt-in; fetches only pinned release assets. */
export async function installPythonRuntime(
  root: string,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const target = currentTarget();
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
  const [parser, binary] = await Promise.all([
    downloadAsset(parserAsset, parserLimit, pins.parserSha256, fetcher),
    downloadAsset(
      binaryAsset(target.os, target.cpu),
      binaryLimit,
      target.binarySha256,
      fetcher,
    ),
  ]);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const generation = randomUUID();
  const staged = join(directory, generation);
  const marker = join(directory, `.enabled.${generation}.tmp`);
  let activated = false;
  try {
    await mkdir(staged, { mode: 0o700 });
    await writeFile(join(staged, parserAsset), parser, {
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
