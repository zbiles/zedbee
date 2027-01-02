import { expect, it } from "vitest";
import { ProjectPrettierTrustRollbackError } from "#src/features/formatting/index.js";
import { InitTransaction } from "#src/features/init/domain/init-transaction.js";

it("undoes every step, newest first, even when one fails", async () => {
  const undone: string[] = [];
  const transaction = new InitTransaction();
  transaction.onRollback(() => Promise.resolve(undone.push("first")));
  transaction.onFileRollback("package.json", () =>
    Promise.reject(new Error("changed by someone else")),
  );
  transaction.onRollback(() => Promise.resolve(undone.push("last")));
  await expect(
    transaction.rollBack(new Error("failed"), undefined),
  ).rejects.toMatchObject({
    name: "InitRollbackError",
    incompletePaths: ["package.json"],
  });
  expect(undone).toEqual(["last", "first"]);
});

it("reports a cancelled setup as cancelled once it is undone", async () => {
  const reason = new Error("cancelled");
  await expect(
    new InitTransaction().rollBack(
      new Error("interrupted write"),
      AbortSignal.abort(reason),
    ),
  ).rejects.toBe(reason);
});

it("says the undo is incomplete when trust could not be restored", async () => {
  await expect(
    new InitTransaction().rollBack(
      new ProjectPrettierTrustRollbackError([]),
      undefined,
    ),
  ).rejects.toMatchObject({ name: "InitRollbackError" });
});
