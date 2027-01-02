import { expect, it } from "vitest";
import { inspectRepository } from "#src/core/project/inspect-repository.js";
import {
  persistProjectPrettierTrust,
  readProjectPrettierTrust,
} from "#src/features/formatting/data/project-trust.js";
import type { InitProposal } from "#src/features/init/contract/types.js";
import { InitTransaction } from "#src/features/init/domain/init-transaction.js";
import { createInitProposal } from "#src/features/init/domain/proposal.js";
import {
  assertProjectEslintPreflight,
  persistTrustGrants,
} from "#src/features/init/domain/trust-grants.js";
import {
  hasProjectEslintTrust,
  persistProjectEslintTrust,
} from "#src/features/lint/data/project/trust.js";
import { createGitRepository } from "#test/helpers/git-repository.js";

const ESLINT: Partial<InitProposal> = {
  projectEslintTrustRoots: ["."],
  projectEslintTrustConfirmed: true,
};

async function repository() {
  const { root } = await createGitRepository();
  const base = createInitProposal(await inspectRepository(root), {
    repositoryRoot: root,
    profile: "recommended",
    hook: "none",
  });
  return {
    root,
    proposal: (part: Partial<InitProposal>) => ({ ...base, ...part }),
  };
}

/** Records the trust a setup asks for, then undoes the setup. */
async function grantThenFail(root: string, proposal: InitProposal) {
  const transaction = new InitTransaction();
  await persistTrustGrants({ root, proposal, signal: undefined, transaction });
  const undo = () => transaction.rollBack(new Error("later step"), undefined);
  return async () => {
    await expect(undo()).rejects.toThrow(/was rolled back/u);
  };
}

it("takes back ESLint trust that a failed setup granted", async () => {
  const { root, proposal } = await repository();
  const undo = await grantThenFail(root, proposal(ESLINT));
  expect(await hasProjectEslintTrust(root, ".", "execute")).toBe(true);
  await undo();
  expect(await hasProjectEslintTrust(root, ".", "execute")).toBe(false);
});

it("keeps ESLint trust that was granted before a failed setup", async () => {
  const { root, proposal } = await repository();
  await persistProjectEslintTrust(root, ".", "execute");
  await (
    await grantThenFail(root, proposal(ESLINT))
  )();
  expect(await hasProjectEslintTrust(root, ".", "execute")).toBe(true);
});

it("does not ask again for ESLint trust that was already granted", async () => {
  const { root, proposal } = await repository();
  const unconfirmed = proposal({ projectEslintTrustRoots: ["."] });
  await expect(assertProjectEslintPreflight(root, unconfirmed)).rejects.toThrow(
    /separate execution trust/u,
  );
  await persistProjectEslintTrust(root, ".", "execute");
  await assertProjectEslintPreflight(root, unconfirmed);
});

it("never trusts project Prettier without a confirmation", async () => {
  const { root, proposal } = await repository();
  await expect(
    persistTrustGrants({
      root,
      proposal: proposal({ projectPrettierTrustRoots: ["."] }),
      signal: undefined,
      transaction: new InitTransaction(),
    }),
  ).rejects.toThrow();
  expect(await readProjectPrettierTrust(root, ".")).toBeUndefined();
});

it("takes back Prettier trust that a failed setup granted", async () => {
  const { root, proposal } = await repository();
  const undo = await grantThenFail(
    root,
    proposal({
      projectPrettierTrustRoots: ["."],
      projectPrettierTrustConfirmed: true,
    }),
  );
  expect(await readProjectPrettierTrust(root, ".")).toBeDefined();
  await undo();
  expect(await readProjectPrettierTrust(root, ".")).toBeUndefined();
});

it("gives back Prettier trust that a failed setup withdrew", async () => {
  const { root, proposal } = await repository();
  await persistProjectPrettierTrust(root, ".");
  const before = await readProjectPrettierTrust(root, ".");
  const undo = await grantThenFail(
    root,
    proposal({ projectPrettierRevokeRoots: ["."] }),
  );
  expect(await readProjectPrettierTrust(root, ".")).toBeUndefined();
  await undo();
  expect(await readProjectPrettierTrust(root, ".")).toBe(before);
});
