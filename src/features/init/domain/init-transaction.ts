import { knownFailureReason } from "./failure-reason.js";
import { InitRefusalError } from "../contract/refusal.js";
import { ProjectPrettierTrustRollbackError } from "#src/features/formatting/index.js";

export class InitRollbackError extends Error {
  constructor(readonly incompletePaths: readonly string[]) {
    super(
      "Zedbee initialization failed and rollback was incomplete." +
        (incompletePaths.length === 0
          ? ""
          : ` Inspect preserved or unrestored paths: ${incompletePaths.map((path) => JSON.stringify(path)).join(", ")}.`),
    );
    this.name = "InitRollbackError";
  }
}

/** Records how to undo each applied step, newest first. */
export class InitTransaction {
  readonly #undo: Array<() => Promise<unknown>> = [];
  readonly #incompletePaths = new Set<string>();

  onRollback(compensate: () => Promise<unknown>): void {
    this.#undo.push(compensate);
  }

  /** As `onRollback`, naming the file when its compensation fails. */
  onFileRollback(
    relativePath: string,
    compensate: () => Promise<unknown>,
  ): void {
    this.onRollback(async () => {
      try {
        await compensate();
      } catch (error) {
        this.#incompletePaths.add(relativePath);
        throw error;
      }
    });
  }

  async rollBack(
    error: unknown,
    signal: AbortSignal | undefined,
  ): Promise<never> {
    let incomplete = error instanceof ProjectPrettierTrustRollbackError;
    for (const compensate of this.#undo.reverse()) {
      try {
        await compensate();
      } catch {
        incomplete = true;
      }
    }
    if (incomplete) throw new InitRollbackError([...this.#incompletePaths]);
    signal?.throwIfAborted();
    const reason = knownFailureReason(error);
    throw new InitRefusalError(
      `Zedbee initialization failed and was rolled back.${reason === undefined ? "" : ` ${reason}`}`,
      { cause: error },
    );
  }
}
