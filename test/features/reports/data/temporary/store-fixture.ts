import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";

export const REPORT_NAME =
  /^zedbee-(?:scan-report|fix-plan)-[0-9]{14}(?:-[0-9]+)?\.json$/u;

export const LOCK_FILE_NAME = ".lifecycle.lock";

export async function fixture(): Promise<{
  repositoryRoot: string;
  temporaryRoot: string;
}> {
  const root = await mkdtemp(join(tmpdir(), "zedbee-report-store-test-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const repositoryRoot = join(root, "private-repository-name");
  const temporaryRoot = join(root, "injected-temporary-root");
  await Promise.all([mkdir(repositoryRoot), mkdir(temporaryRoot)]);
  return { repositoryRoot, temporaryRoot };
}

export interface StoredState {
  readonly schemaVersion: number;
  readonly reports: readonly {
    readonly fileName: string;
    readonly createdAtMs: number;
  }[];
}

export async function storedState(reportPath: string): Promise<{
  path: string;
  value: StoredState;
}> {
  const repositoryDirectory = dirname(reportPath);
  const stateName = (await readdir(repositoryDirectory)).find(
    (entry) => entry === ".lifecycle.json",
  );
  if (stateName === undefined) throw new Error("Lifecycle state not found");
  const path = join(repositoryDirectory, stateName);
  return {
    path,
    value: JSON.parse(await readFile(path, "utf8")) as StoredState,
  };
}

export async function repositoryDirectory(
  repositoryRoot: string,
  temporaryRoot: string,
): Promise<string> {
  const canonicalRepositoryRoot = await realpath(repositoryRoot);
  const repositoryHash = createHash("sha256")
    .update("zedbee-temporary-reports:kernel-lock-v2\0", "utf8")
    .update(canonicalRepositoryRoot, "utf8")
    .digest("hex")
    .slice(0, 32);
  const identity = userInfo();
  const namespace =
    Number.isSafeInteger(identity.uid) && identity.uid >= 0
      ? `zedbee-u${identity.uid}`
      : `zedbee-user-${createHash("sha256")
          .update(identity.username, "utf8")
          .digest("hex")
          .slice(0, 32)}`;
  return join(await realpath(temporaryRoot), namespace, repositoryHash);
}
