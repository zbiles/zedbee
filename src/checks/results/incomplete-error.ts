import { sanitizeStructuralParseFailures } from "../structural-security/parse-failures.js";
import type {
  StructuralParseFailures,
  IncompleteDisposition,
} from "../../findings/types.js";
import { normalizeRepositoryRelativePath } from "../../shared/repository-path.js";
import { displayLabel, displayProse } from "../../shared/display-text.js";
import { sanitizeAnalyzerDiagnostic } from "./diagnostics.js";
import { type AnalyzerDiagnostic } from "../../findings/analyzer-diagnostic.js";

export interface CheckIncompleteErrorOptions {
  readonly diagnostic?: AnalyzerDiagnostic;
  readonly code: string;
  readonly message: string;
  readonly remediation: string;
  readonly path?: string;
  readonly parseFailures?: StructuralParseFailures;
  readonly paths?: readonly string[];
  readonly snapshot?: "last-commit" | "staged";
  readonly projectPaths?: readonly string[];
  readonly disposition?: IncompleteDisposition;
}

/** A deliberately small, display-safe boundary for expected incomplete checks. */
export class CheckIncompleteError extends Error {
  readonly diagnostic?: AnalyzerDiagnostic;
  readonly code: string;
  readonly remediation: string;
  readonly path?: string;
  readonly parseFailures?: StructuralParseFailures;
  readonly paths?: readonly string[];
  readonly snapshot?: "last-commit" | "staged";
  readonly projectPaths?: readonly string[];
  readonly disposition?: IncompleteDisposition;

  constructor(options: CheckIncompleteErrorOptions) {
    const message = displayProse(options.message, "incomplete error message", {
      allowEmpty: true,
    });
    super(message);
    this.name = "CheckIncompleteError";
    if (options.diagnostic !== undefined)
      this.diagnostic = sanitizeAnalyzerDiagnostic(options.diagnostic);
    this.code = displayLabel(options.code, "incomplete error code");
    this.remediation = displayProse(
      options.remediation,
      "incomplete error remediation",
      { allowEmpty: true },
    );
    if (options.path !== undefined) {
      this.path = normalizeRepositoryRelativePath(options.path);
    }
    if (options.parseFailures !== undefined)
      this.parseFailures = sanitizeStructuralParseFailures(
        options.parseFailures,
      );
    if (options.paths !== undefined) {
      this.paths = Object.freeze(
        [...new Set(options.paths.map(normalizeRepositoryRelativePath))].sort(),
      );
    }
    if (
      options.snapshot !== undefined &&
      options.snapshot !== "last-commit" &&
      options.snapshot !== "staged"
    ) {
      throw new TypeError("Expected a valid snapshot label");
    }
    if (options.snapshot !== undefined) this.snapshot = options.snapshot;
    if (options.projectPaths !== undefined) {
      this.projectPaths = Object.freeze(
        [
          ...new Set(options.projectPaths.map(normalizeRepositoryRelativePath)),
        ].sort(),
      );
    }
    if (
      options.disposition !== undefined &&
      options.disposition !== "block" &&
      options.disposition !== "warn"
    ) {
      throw new TypeError("Expected a valid incomplete disposition");
    }
    if (options.disposition !== undefined) {
      this.disposition = options.disposition;
    }
    Object.freeze(this);
  }
}

/** Public fields of a deliberate analyzer failure. Exception internals stay local. */
export function incompleteErrorDetails(
  error: CheckIncompleteError,
  diagnostic = error.diagnostic,
): CheckIncompleteErrorOptions {
  const {
    code,
    message,
    remediation,
    path,
    paths,
    snapshot,
    projectPaths,
    parseFailures,
    disposition,
  } = error;
  return {
    code,
    message,
    remediation,
    ...(path === undefined ? {} : { path }),
    ...(paths === undefined ? {} : { paths }),
    ...(snapshot === undefined ? {} : { snapshot }),
    ...(projectPaths === undefined ? {} : { projectPaths }),
    ...(parseFailures === undefined ? {} : { parseFailures }),
    ...(disposition === undefined ? {} : { disposition }),
    ...(diagnostic === undefined ? {} : { diagnostic }),
  };
}
