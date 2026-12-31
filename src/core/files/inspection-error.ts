type RepositoryInspectionErrorCode =
  "INVALID_SNAPSHOT_DATA" | "UNSAFE_SNAPSHOT_PATH";

type SymlinkFailureReason =
  "unresolved-symlink" | "external-symlink" | "excluded-symlink";

export class RepositoryInspectionError extends Error {
  readonly code: RepositoryInspectionErrorCode;

  readonly path?: string;
  readonly reason?: SymlinkFailureReason;
  readonly targetKind?: "directory" | "file";

  constructor(
    code: RepositoryInspectionErrorCode,
    message: string,
    link?: {
      path: string;
      reason: SymlinkFailureReason;
      targetKind?: "directory" | "file";
    },
  ) {
    super(message);
    this.name = "RepositoryInspectionError";
    this.code = code;
    if (link !== undefined) {
      this.path = link.path;
      this.reason = link.reason;
      if (link.targetKind !== undefined) this.targetKind = link.targetKind;
    }
  }
}
