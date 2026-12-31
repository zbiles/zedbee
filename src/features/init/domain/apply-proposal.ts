import { InitRefusalError } from "../contract/refusal.js";
import { HOOK_PATHS, hooksPathValue } from "../../hooks/index.js";
import { canonicalPath } from "../../../core/platform/canonical-path.js";
import { resolve } from "node:path";
import { CONFIG_FILENAME } from "../../../core/configuration/selection-path.js";
import { replaceHooksPath } from "../data/hooks-path-setting.js";
import {
  unsafeTarget,
  validateGitConfig,
  validateChange,
  type ValidatedInitChange,
} from "../data/change-targets.js";
import { InitTransaction } from "./init-transaction.js";
import { atomicReplace, removeOwned } from "../data/owned-write.js";
import { verifyExecutableImportProvenance } from "../data/prettier/import-provenance.js";
import {
  assertProjectEslintPreflight,
  persistTrustGrants,
} from "./trust-grants.js";
import type {
  ApplyInitDependencies,
  ApplyResult,
  InitProposal,
} from "../contract/types.js";

const STALE_HOOKS_PATH =
  "Zedbee initialization proposal is stale: Git's core.hooksPath changed after the preview. Rerun zedbee init.";

async function assertHooksPathFresh(
  root: string,
  proposal: InitProposal,
): Promise<void> {
  if (proposal.hooksPathChange !== undefined) await validateGitConfig(root);
  if (
    proposal.hooksPathChange !== undefined &&
    (proposal.hooksPathChange.after !== HOOK_PATHS.huskyRuntime ||
      (await hooksPathValue(root)) !== proposal.hooksPathChange.before)
  ) {
    throw new InitRefusalError(STALE_HOOKS_PATH);
  }
}

async function validateProposalFiles(
  root: string,
  files: InitProposal["files"],
): Promise<readonly ValidatedInitChange[]> {
  const validated: ValidatedInitChange[] = [];
  const paths = new Set<string>();
  for (const change of files) {
    const state = await validateChange(root, change);
    if (paths.has(state.path)) throw unsafeTarget();
    paths.add(state.path);
    validated.push({ change, ...state });
  }
  return validated;
}

/** Whether a file setup owns outright already has the proposed contents. */
function isAlreadyWritten(
  { change, before, mode }: ValidatedInitChange,
  proposedMode: number,
): boolean {
  return (
    (change.relativePath === CONFIG_FILENAME ||
      change.relativePath === HOOK_PATHS.huskyAttributes ||
      change.relativePath.startsWith(".husky/_/")) &&
    before === change.after &&
    mode === proposedMode
  );
}

/** Writes each file and returns the repository paths that changed. */
async function writeValidatedFiles(
  root: string,
  validated: readonly ValidatedInitChange[],
  dependencies: ApplyInitDependencies,
  transaction: InitTransaction,
): Promise<readonly string[]> {
  const { signal } = dependencies;
  const updatedFiles: string[] = [];
  for (const [index, { change, path }] of validated.entries()) {
    await dependencies.beforeWrite?.(index, change);
    signal?.throwIfAborted();
    const { before, ...refreshed } = await validateChange(root, change);
    if (refreshed.path !== path) throw unsafeTarget();
    const mode = change.relativePath.startsWith(".husky/_/")
      ? change.mode
      : refreshed.mode;
    if (isAlreadyWritten({ change, before, ...refreshed }, mode)) continue;
    signal?.throwIfAborted();
    const written = await atomicReplace(path, change.after, mode);
    updatedFiles.push(change.relativePath);
    transaction.onFileRollback(change.relativePath, async () => {
      if (before === null) {
        await removeOwned(path, written);
      } else await atomicReplace(path, before, refreshed.mode, written);
    });
  }
  return updatedFiles;
}

async function applyHooksPathChange(
  root: string,
  proposal: InitProposal,
  signal: AbortSignal | undefined,
  transaction: InitTransaction,
): Promise<void> {
  const change = proposal.hooksPathChange;
  if (change === undefined) return;
  await validateGitConfig(root);
  if ((await hooksPathValue(root)) !== change.before)
    throw new InitRefusalError(STALE_HOOKS_PATH);
  transaction.onRollback(await replaceHooksPath(root, change.after, signal));
}

export async function applyInitProposal(
  proposal: InitProposal,
  dependencies: ApplyInitDependencies = {},
): Promise<ApplyResult> {
  const signal = dependencies.signal;
  signal?.throwIfAborted();
  const root = await canonicalPath(resolve(proposal.repositoryRoot)).catch(
    () => {
      throw unsafeTarget();
    },
  );
  await assertProjectEslintPreflight(root, proposal);
  await assertHooksPathFresh(root, proposal);
  const validated = await validateProposalFiles(root, proposal.files);
  if (proposal.executableEvaluatedConfigs !== undefined) {
    await verifyExecutableImportProvenance(
      root,
      proposal.executableEvaluatedConfigs,
    );
  }
  const transaction = new InitTransaction();
  try {
    const files = await writeValidatedFiles(
      root,
      validated,
      dependencies,
      transaction,
    );
    await applyHooksPathChange(root, proposal, signal, transaction);
    await persistTrustGrants({ root, proposal, signal, transaction });
    signal?.throwIfAborted();
    return Object.freeze({
      applied: true,
      files: Object.freeze(files),
      rolledBack: false,
    });
  } catch (error) {
    return transaction.rollBack(error, signal);
  }
}
