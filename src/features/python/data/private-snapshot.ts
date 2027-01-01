import { TEMPORARY_FOLDERS } from "../../../shared/temporary-folders.js";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { incompletePythonAnalysis } from "../contract/analysis-error.js";

/** A private folder that holds one snapshot's sources while Ruff reads them. */
export async function createPrivateSnapshot(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), TEMPORARY_FOLDERS.python)));
}

export async function removePrivateSnapshot(root: string): Promise<void> {
  await rm(root, { recursive: true, force: true });
}

export async function writeSource(
  root: string,
  file: { readonly path: string; readonly text: string },
): Promise<void> {
  const full = resolve(root, ...file.path.split("/"));
  if (!full.startsWith(root + sep)) throw incompletePythonAnalysis();
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, file.text, { mode: 0o600 });
}
