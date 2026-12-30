import type { AnalyzerDiagnostic } from "../../core/findings/analyzer-diagnostic.js";
import type { StructuralParseFailures } from "../../core/findings/types.js";
import { defined } from "../../shared/defined.js";
import type {
  CheckResult,
  IncompleteDisposition,
} from "../../core/findings/types.js";

export interface IncompleteResultInput {
  readonly diagnostic?: AnalyzerDiagnostic;
  readonly checkId: string;
  readonly durationMs: number;
  readonly code: string;
  readonly message: string;
  readonly target?: string;
  readonly path?: string;
  readonly parseFailures?: StructuralParseFailures;
  readonly paths?: readonly string[];
  readonly snapshot?: "last-commit" | "staged";
  readonly projectPaths?: readonly string[];
  readonly remediation: string;
  readonly disposition?: IncompleteDisposition;
}

export function incompleteResult(input: IncompleteResultInput): CheckResult {
  return {
    checkId: input.checkId,
    ...defined({ target: input.target }),
    status: "incomplete",
    durationMs: input.durationMs,
    findings: [],
    ...defined({ incompleteDisposition: input.disposition }),
    error: {
      ...defined({ diagnostic: input.diagnostic }),
      code: input.code,
      message: input.message,
      ...defined({
        path: input.path,
        parseFailures: input.parseFailures,
        paths: input.paths,
        snapshot: input.snapshot,
        projectPaths: input.projectPaths,
      }),
      remediation: input.remediation,
    },
  };
}
