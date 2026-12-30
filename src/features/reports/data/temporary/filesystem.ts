import { isFileNotFound } from "../../../../shared/path-errors.js";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  unlink,
  type FileHandle,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorCode, warning, type ReportMaintenanceWarning } from "./common.js";

async function containedDirectoryPath(
  path: string,
  canonicalParent: string,
  identity: { readonly dev: number; readonly ino: number },
): Promise<string> {
  const canonicalPath = await realpath(path);
  const current = await lstat(path);
  if (
    current.isSymbolicLink() ||
    !current.isDirectory() ||
    current.dev !== identity.dev ||
    current.ino !== identity.ino ||
    dirname(canonicalPath) !== canonicalParent
  ) {
    throw new TypeError("Managed temporary-report boundary escapes its parent");
  }
  return canonicalPath;
}

export async function ensureManagedDirectory(
  canonicalParent: string,
  name: string,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  const path = join(canonicalParent, name);
  await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if (errorCode(error) !== "EEXIST") throw error;
  });
  const expected = await lstat(path);
  if (!expected.isDirectory() || expected.isSymbolicLink()) {
    throw new TypeError("Managed temporary-report boundary is not a directory");
  }
  if (platform === "win32") {
    return containedDirectoryPath(path, canonicalParent, expected);
  }
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    const opened = await handle.stat();
    if (
      !opened.isDirectory() ||
      opened.dev !== expected.dev ||
      opened.ino !== expected.ino
    ) {
      throw new TypeError("Managed temporary-report boundary changed");
    }
    await handle.chmod(0o700);
    return await containedDirectoryPath(path, canonicalParent, opened);
  } finally {
    await handle.close();
  }
}

export async function syncTemporaryReportDirectory(
  directory: string,
  platform: NodeJS.Platform = process.platform,
): Promise<void> {
  if (platform === "win32") return;
  const handle = await open(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function writeSyncedAndClose(
  handle: FileHandle,
  contents: string,
  subject: string,
  warnings: ReportMaintenanceWarning[],
): Promise<void> {
  let open = true;
  try {
    await handle.chmod(0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    open = false;
  } finally {
    if (open) {
      await handle.close().catch((error: unknown) => {
        warnings.push(
          warning(
            "TEMP_REPORT_CLEANUP_FAILED",
            `${subject} could not be closed (${errorCode(error)}).`,
          ),
        );
      });
    }
  }
}

export async function atomicReplace(
  directory: string,
  destination: string,
  contents: string,
  warnings: ReportMaintenanceWarning[],
): Promise<void> {
  const temporary = join(directory, `.write-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  let renamed = false;
  try {
    await writeSyncedAndClose(
      handle,
      contents,
      "An atomic temporary file",
      warnings,
    );
    await rename(temporary, destination);
    renamed = true;
    await syncTemporaryReportDirectory(directory);
  } finally {
    if (!renamed) {
      await unlink(temporary).catch((error: unknown) => {
        if (!isFileNotFound(error)) {
          warnings.push(
            warning(
              "TEMP_REPORT_CLEANUP_FAILED",
              `An atomic temporary file could not be removed (${errorCode(error)}).`,
            ),
          );
        }
      });
    }
  }
}
