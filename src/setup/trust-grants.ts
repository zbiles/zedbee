import {
  hasProjectEslintTrust,
  persistProjectEslintTrust,
  revokeProjectEslintCapability,
} from "../checks/eslint/project/trust.js";
import {
  persistProjectPrettierTrust,
  restoreProjectPrettierTrust,
  revokeProjectPrettierTrust,
} from "../checks/prettier/project-trust.js";
import { unsafeTarget } from "./change-targets.js";
import { ProjectEslintSetupError } from "./eslint-setup.js";
import type { InitTransaction } from "./init-transaction.js";
import type { InitProposal } from "./types.js";

async function assertEslintTrustConfirmed(
  root: string,
  eslintRoots: readonly string[],
  proposal: InitProposal,
): Promise<void> {
  if (eslintRoots.length > 0 && proposal.projectEslintTrustConfirmed !== true) {
    for (const projectRoot of eslintRoots) {
      if (!(await hasProjectEslintTrust(root, projectRoot, "execute")))
        throw new ProjectEslintSetupError(
          "Project ESLint requires separate execution trust. Use --trust-project-eslint or confirm its disclosure interactively.",
        );
    }
  }
  if (
    eslintRoots.length > 0 &&
    proposal.projectEslintMessages === "full" &&
    proposal.projectEslintMessagesConfirmed !== true
  ) {
    for (const projectRoot of eslintRoots) {
      if (!(await hasProjectEslintTrust(root, projectRoot, "messages")))
        throw new ProjectEslintSetupError(
          "Full project ESLint messages require separate source-disclosure consent. Use --allow-project-eslint-messages or choose redacted messages.",
        );
    }
  }
}

export async function assertProjectEslintPreflight(
  root: string,
  proposal: InitProposal,
): Promise<void> {
  const conflicts = proposal.eslintConflicts ?? [];
  if (conflicts.length > 0)
    throw new ProjectEslintSetupError(conflicts.join(" "));
  await assertEslintTrustConfirmed(
    root,
    proposal.projectEslintTrustRoots ?? [],
    proposal,
  );
}

interface TrustGrantRequest {
  readonly root: string;
  readonly proposal: InitProposal;
  readonly signal: AbortSignal | undefined;
  readonly transaction: InitTransaction;
}

async function persistEslintCapabilities(
  { root, proposal, signal, transaction }: TrustGrantRequest,
  projectRoot: string,
): Promise<void> {
  for (const capability of ["execute", "messages"] as const) {
    const confirmed =
      capability === "execute"
        ? proposal.projectEslintTrustConfirmed
        : proposal.projectEslintMessagesConfirmed;
    if (
      confirmed === true &&
      !(await hasProjectEslintTrust(root, projectRoot, capability))
    ) {
      signal?.throwIfAborted();
      await persistProjectEslintTrust(root, projectRoot, capability);
      transaction.onRollback(() =>
        revokeProjectEslintCapability(root, projectRoot, capability),
      );
    }
  }
}

export async function persistTrustGrants(
  request: TrustGrantRequest,
): Promise<void> {
  const { root, proposal, signal, transaction } = request;
  if (
    proposal.projectPrettierTrustRoots !== undefined &&
    proposal.projectPrettierTrustRoots.length > 0
  ) {
    if (proposal.projectPrettierTrustConfirmed !== true) {
      throw unsafeTarget();
    }
    for (const projectRoot of proposal.projectPrettierTrustRoots) {
      signal?.throwIfAborted();
      const previous = await persistProjectPrettierTrust(root, projectRoot);
      transaction.onRollback(() => restoreProjectPrettierTrust(root, previous));
    }
  }
  for (const projectRoot of proposal.projectEslintTrustRoots ?? []) {
    await persistEslintCapabilities(request, projectRoot);
  }
  if (
    proposal.projectPrettierRevokeRoots !== undefined &&
    proposal.projectPrettierRevokeRoots.length > 0
  ) {
    // Switching projects to managed/off withdraws their executable-code
    // grants in the same transaction; a failure restores each previous value.
    for (const projectRoot of proposal.projectPrettierRevokeRoots) {
      signal?.throwIfAborted();
      const revoked = await revokeProjectPrettierTrust(root, projectRoot);
      // This revocation removes a group of Git keys. Reinsert those keys in
      // their prior order when the undo stack is unwound.
      for (const previous of revoked.toReversed())
        transaction.onRollback(() =>
          restoreProjectPrettierTrust(root, previous),
        );
    }
  }
}
