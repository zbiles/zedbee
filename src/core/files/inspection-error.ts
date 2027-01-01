type RepositoryInspectionErrorCode =
  "INVALID_SNAPSHOT_DATA" | "UNSAFE_SNAPSHOT_PATH";

export type InspectionFailureReason =
  | "unresolved-symlink"
  | "external-symlink"
  | "excluded-symlink"
  | "invalid-json"
  | "invalid-yaml"
  | "invalid-value";

export class RepositoryInspectionError extends Error {
  readonly code: RepositoryInspectionErrorCode;

  readonly path?: string;
  readonly reason?: InspectionFailureReason;
  readonly targetKind?: "directory" | "file";

  constructor(
    code: RepositoryInspectionErrorCode,
    message: string,
    details?: {
      path: string;
      reason: InspectionFailureReason;
      targetKind?: "directory" | "file";
    },
  ) {
    super(message);
    this.name = "RepositoryInspectionError";
    this.code = code;
    if (details !== undefined) {
      this.path = details.path;
      this.reason = details.reason;
      if (details.targetKind !== undefined)
        this.targetKind = details.targetKind;
    }
  }
}
