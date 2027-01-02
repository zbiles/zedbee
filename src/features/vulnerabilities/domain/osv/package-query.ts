import {
  validateExactVersion,
  validatePackageName,
} from "#src/core/project/lockfiles/normalize.js";
import { OsvAnalysisError } from "./errors.js";
import type { OsvPackageQuery } from "#src/features/vulnerabilities/contract/osv/types.js";

export function osvQueryKey(query: OsvPackageQuery): string {
  return JSON.stringify([query.ecosystem, query.name, query.version]);
}

function safeQuery(query: OsvPackageQuery): OsvPackageQuery {
  if (query.ecosystem !== "npm") {
    throw new OsvAnalysisError(
      "OSV_RESPONSE_INVALID",
      "Zedbee received an unsupported OSV package ecosystem.",
    );
  }
  try {
    return Object.freeze({
      name: validatePackageName(query.name),
      version: validateExactVersion(query.version),
      ecosystem: "npm",
    });
  } catch {
    throw new OsvAnalysisError(
      "OSV_RESPONSE_INVALID",
      "Zedbee received an invalid OSV package query.",
    );
  }
}

/** Validated queries by key, reduced to the fields OSV may be sent. */
export function uniqueQueries(
  packages: readonly OsvPackageQuery[],
): ReadonlyMap<string, OsvPackageQuery> {
  const unique = new Map<string, OsvPackageQuery>();
  for (const candidate of packages) {
    const safe = safeQuery(candidate);
    const key = osvQueryKey(safe);
    if (!unique.has(key)) unique.set(key, safe);
  }
  return unique;
}
