import { access } from "node:fs/promises";

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export const TEST_BLOB = "0123456789012345678901234567890123456789";

// Model the explicit positive evidence Git returns for an unborn branch.
export async function unbornTryRun(args: readonly string[]) {
  if (args[0] === "symbolic-ref")
    return { stdout: "refs/heads/main", stderr: "", exitCode: 0 };
  if (args[0] === "show-ref" && args[1] === "--exists")
    return { stdout: "", stderr: "", exitCode: 2 };
  return { stdout: "", stderr: "", exitCode: 128 };
}

export function treeRecord(path = "value.ts"): string {
  return `100644 blob ${TEST_BLOB}\t${path}\0`;
}

export function debugRecord(path = "value.ts"): string {
  return `${path}\0  ctime: 0:0\n  mtime: 0:0\n  dev: 0\tino: 0\n  uid: 0\tgid: 0\n  size: 0\tflags: 0\n`;
}
