import { isRecord } from "../../../shared/is-record.js";
import { createRequire } from "node:module";
import type { ComparisonContext } from "../../findings/comparison-context.js";
import { ZEDBEE_VERSION } from "../../../shared/package-version.js";

const typescriptVersion: string = createRequire(import.meta.url)(
  "typescript/package.json",
).version;

export function sanitizeComparisonContext(value: unknown): ComparisonContext {
  if (!isRecord(value)) throw new TypeError("Invalid comparison context");
  const v = value as Record<string, unknown>;
  if (
    Object.keys(v).sort().join() !==
      [
        "version",
        "status",
        "reason",
        "swarmVersion",
        "analyzerVersion",
        "analyzerRevision",
      ]
        .sort()
        .join() ||
    v.version !== 1 ||
    v.analyzerRevision !== "comparison-context-v1" ||
    !["comparable", "environment-incomplete", "unverified"].includes(
      String(v.status),
    ) ||
    ![
      "captured-inputs",
      "required-installation-unavailable",
      "inputs-changed",
      "unsupported-inputs",
    ].includes(String(v.reason)) ||
    ![v.swarmVersion, v.analyzerVersion].every(
      (x) => typeof x === "string" && /^[0-9][0-9A-Za-z.+-]{0,127}$/u.test(x),
    )
  )
    throw new TypeError("Invalid comparison context");
  if (
    (v.status === "comparable") !== (v.reason === "captured-inputs") ||
    (v.status === "environment-incomplete") !==
      (v.reason === "required-installation-unavailable")
  )
    throw new TypeError("Invalid comparison evidence");
  return Object.freeze({ ...v }) as unknown as ComparisonContext;
}

export function comparisonContext(
  status: ComparisonContext["status"] = "comparable",
  reason: ComparisonContext["reason"] = "captured-inputs",
): ComparisonContext {
  return Object.freeze({
    version: 1,
    status,
    reason,
    swarmVersion: ZEDBEE_VERSION,
    analyzerVersion: typescriptVersion,
    analyzerRevision: "comparison-context-v1",
  });
}

export function incompleteComparisonContext(
  code: string | undefined,
): ComparisonContext | undefined {
  if (code === "COMPARISON_INSTALLATION_UNAVAILABLE")
    return comparisonContext(
      "environment-incomplete",
      "required-installation-unavailable",
    );
  if (code === "COMPARISON_INPUTS_CHANGED")
    return comparisonContext("unverified", "inputs-changed");
  if (
    code === "COMPARISON_INPUTS_UNVERIFIED" ||
    code === "COMPARISON_INPUTS_LIMIT_EXCEEDED"
  )
    return comparisonContext("unverified", "unsupported-inputs");
  return undefined;
}
