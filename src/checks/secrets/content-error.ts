import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";

export type SecretContentErrorCode =
  "SECRET_FILE_INVALID_UTF8" | "SECRET_FILE_TOO_LARGE" | "SECRET_FILE_UNSAFE";

export class SecretContentError extends Error {
  readonly code: SecretContentErrorCode;
  readonly path: string;
  readonly remediation: string;

  constructor(options: {
    readonly code: SecretContentErrorCode;
    readonly message: string;
    readonly path: string;
    readonly remediation: string;
  }) {
    super(options.message);
    this.name = "SecretContentError";
    this.code = options.code;
    this.path = normalizeRepositoryRelativePath(options.path);
    this.remediation = options.remediation;
    Object.freeze(this);
  }
}

/** For a path that is not, or no longer safely resolves to, a regular file. */
export function unsafeSecretFile(path: string): SecretContentError {
  return new SecretContentError({
    code: "SECRET_FILE_UNSAFE",
    message: "Secret analysis only scans regular files in the selected target.",
    path,
    remediation:
      "Provide a regular file at this path or remove it from the selected target, then retry.",
  });
}
