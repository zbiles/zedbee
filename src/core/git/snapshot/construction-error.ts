import { SnapshotError, type ValidatedSnapshotPath } from "./path.js";

export class SnapshotConstructionCleanupError extends Error {
  readonly constructionError: SnapshotError;
  readonly temporaryPath?: ValidatedSnapshotPath;

  constructor(
    constructionError: SnapshotError,
    temporaryPath?: ValidatedSnapshotPath,
  ) {
    super("Zedbee snapshot construction and cleanup both failed.");
    this.name = "SnapshotConstructionCleanupError";
    this.constructionError = constructionError;
    if (temporaryPath !== undefined) this.temporaryPath = temporaryPath;
  }
}

export function safeConstructionError(error: unknown): SnapshotError {
  if (error instanceof SnapshotError && error.code === "INVALID_INDEX_PATH") {
    return new SnapshotError(
      error.code,
      "Zedbee refused an invalid selected repository path.",
    );
  }
  if (error instanceof SnapshotError && error.code === "INVALID_TEMP_PATH") {
    return new SnapshotError(
      error.code,
      "Zedbee refused an unsafe temporary snapshot path.",
    );
  }
  if (error instanceof SnapshotError && error.code === "UNRESOLVED_INDEX") {
    return new SnapshotError(
      error.code,
      "Zedbee cannot build snapshots for an unresolved index.",
    );
  }
  return new SnapshotError(
    "SNAPSHOT_CONSTRUCTION_FAILED",
    "Zedbee could not construct the selected snapshots.",
  );
}
