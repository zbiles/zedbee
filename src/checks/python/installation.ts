import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { chmod, lstat, mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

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
export async function discoverPythonInstallation(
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
          await readRegularFile(join(projectRoot, "package.json"), 1024 * 1024)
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
              "zedbee-python is declared but not installed. Install dependencies with optional packages enabled.",
          };
      }
    } catch {
      /* no project manifest */
    }
    return { status: "absent" };
  }
  const target = pins.targets.find(
    ({ os, cpu }) => os === process.platform && cpu === process.arch,
  );
  if (!target)
    return {
      status: "broken",
      reason: `Python checks do not support ${process.platform}-${process.arch}.`,
    };
  if (process.platform === "linux") {
    const report = process.report?.getReport() as
      { header?: { glibcVersionRuntime?: string } } | undefined;
    if (!report?.header?.glibcVersionRuntime)
      return {
        status: "broken",
        reason:
          "Python checks require GNU libc on Linux; musl is not supported.",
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
    const binaryBytes = await readRegularFile(executable, 64 * 1024 * 1024);
    const digest = createHash("sha256").update(binaryBytes).digest("hex");
    if (digest !== target.binarySha256)
      return {
        status: "broken",
        reason:
          "The installed Ruff binary failed its integrity check. Reinstall zedbee-python.",
      };
    const parser = join(dirname(companion), "parser.js");
    const parserBytes = await readRegularFile(parser, 1024 * 1024);
    const parserDigest = createHash("sha256").update(parserBytes).digest("hex");
    if (parserDigest !== pins.parserSha256)
      return {
        status: "broken",
        reason:
          "The installed Python parser failed its integrity check. Reinstall zedbee-python.",
      };
    const scratch = await mkdtemp(join(tmpdir(), "zedbee-python-"));
    try {
      const verifiedExecutable = join(
        scratch,
        target.os === "win32" ? "ruff.exe" : "ruff",
      );
      await writeFile(verifiedExecutable, binaryBytes, {
        mode: 0o700,
        flag: "wx",
      });
      await chmod(verifiedExecutable, 0o700);
      return {
        status: "available",
        executable: verifiedExecutable,
        parser: `data:text/javascript;base64,${parserBytes.toString("base64")}`,
        cleanup: () => rm(scratch, { recursive: true, force: true }),
      };
    } catch (error) {
      await rm(scratch, { recursive: true, force: true });
      throw error;
    }
  } catch {
    return {
      status: "broken",
      reason:
        "The platform-specific Ruff package is missing or unreadable. Reinstall zedbee-python with optional dependencies enabled.",
    };
  }
}
