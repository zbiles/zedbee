/**
 * - index: exactly what is staged, the content the next commit would record.
 * - worktree: every current edit, staged or not, including untracked files.
 * - base: committed changes since a merge base.
 */
export type ScanMode = "index" | "worktree" | "base";

/** Only a staged scan says whether the next commit may proceed. */
export function gatesCommit(mode: ScanMode): boolean {
  return mode === "index";
}
