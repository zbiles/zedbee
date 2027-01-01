import { TEMPORARY_FOLDERS } from "../../../shared/temporary-folders.js";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "../../../shared/settings/limits.js";
import pins from "./pins.json" with { type: "json" };
import { readRegularFile } from "../../../shared/read-regular-file.js";
import {
  ruffBinaryName,
  verifyRuntimeAsset,
  type RuntimeTarget,
} from "./runtime-assets.js";

export type PythonInstallation =
  | { status: "absent" }
  | { status: "broken"; reason: string }
  | {
      status: "available";
      executable: string;
      parser: string;
      cleanup: () => Promise<void>;
    };

async function stageRuntime(
  binary: Buffer,
  parser: Buffer,
  target: RuntimeTarget,
): Promise<PythonInstallation> {
  const scratch = await mkdtemp(join(tmpdir(), TEMPORARY_FOLDERS.python));
  try {
    const executable = join(scratch, ruffBinaryName(target));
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

/**
 * Read and verify both runtime files, then copy them somewhere private so the
 * bytes that run are the bytes that were checked.
 */
export async function stageVerifiedRuntime(
  target: RuntimeTarget,
  binaryPath: string,
  parserPath: string,
): Promise<PythonInstallation> {
  const binary = await readRegularFile(binaryPath, LIMITS.python.runtimeBytes);
  const parser = await readRegularFile(parserPath, LIMITS.python.parserBytes);
  verifyRuntimeAsset(binary, target.binarySha256);
  verifyRuntimeAsset(parser, pins.parserSha256);
  return await stageRuntime(binary, parser, target);
}
