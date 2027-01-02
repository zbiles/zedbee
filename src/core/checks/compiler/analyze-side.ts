import type { CheckId } from "#src/core/catalog/check-ids.js";
import type { SnapshotSide } from "#src/core/configuration/file-policy.js";
import {
  CheckIncompleteError,
  incompleteErrorDetails,
} from "../failures/incomplete-error.js";
import { configurationIncompleteError } from "./projects.js";

/** Runs one side of a check, so a failure says which version has the problem. */
export async function analyzeSide<Result>(
  checkId: CheckId,
  side: SnapshotSide,
  analyze: () => Promise<Result>,
): Promise<Result> {
  try {
    return await analyze();
  } catch (error) {
    if (!(error instanceof CheckIncompleteError))
      throw configurationIncompleteError(error, checkId, side) ?? error;
    if (error.snapshot !== undefined) throw error;
    throw new CheckIncompleteError({
      ...incompleteErrorDetails(error),
      snapshot: side === "baseline" ? "last-commit" : "staged",
    });
  }
}
