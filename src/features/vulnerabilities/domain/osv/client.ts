import { LIMITS } from "#src/shared/settings/limits.js";
import { chunks, settleBatch } from "./batches.js";
import { OsvAnalysisError } from "./errors.js";
import { normalizeAdvisory } from "./normalize-advisory.js";
import { uniqueQueries } from "./package-query.js";
import { queryAdvisoryIds } from "./query-advisory-ids.js";
import { advisoryResponseSchema } from "./schemas.js";
import {
  createOsvRequest,
  osvRetryDelay,
  type OsvRequest,
  type OsvTransportOptions,
} from "./transport.js";
import type {
  OsvAdvisory,
  OsvClient,
  OsvPackageQuery,
} from "#src/features/vulnerabilities/contract/osv/types.js";

const OSV_ORIGIN = "https://api.osv.dev";
const QUERY_BATCH_URL = `${OSV_ORIGIN}/v1/querybatch`;

const PROBE_QUERY: OsvPackageQuery = Object.freeze({
  name: "@zedbee/osv-connectivity-probe",
  version: "0.0.0",
  ecosystem: "npm",
});

interface OsvClientOptions extends Partial<OsvTransportOptions> {
  readonly batchSize?: number;
  readonly detailConcurrency?: number;
  readonly maxPages?: number;
}

async function fetchAdvisory(
  request: OsvRequest,
  id: string,
  signal: AbortSignal,
): Promise<OsvAdvisory> {
  const raw = await request(
    `${OSV_ORIGIN}/v1/vulns/${encodeURIComponent(id)}`,
    { method: "GET", headers: { accept: "application/json" } },
    signal,
  );
  const parsed = advisoryResponseSchema.safeParse(raw);
  if (!parsed.success || parsed.data.id !== id) {
    throw new OsvAnalysisError(
      "OSV_RESPONSE_INVALID",
      "OSV returned an invalid advisory response.",
    );
  }
  return normalizeAdvisory(parsed.data);
}

async function fetchAdvisories(
  request: OsvRequest,
  ids: readonly string[],
  concurrency: number,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, OsvAdvisory>> {
  const advisories = new Map<string, OsvAdvisory>();
  for (const batch of chunks(ids, concurrency)) {
    await settleBatch(batch, async (id) => {
      advisories.set(id, await fetchAdvisory(request, id, signal));
    });
  }
  return advisories;
}

function advisoriesFor(
  ids: ReadonlySet<string>,
  advisories: ReadonlyMap<string, OsvAdvisory>,
): readonly OsvAdvisory[] {
  return Object.freeze(
    [...ids].sort().flatMap((id) => {
      const advisory = advisories.get(id);
      return advisory === undefined ? [] : [advisory];
    }),
  );
}

export function createOsvClient(options: OsvClientOptions = {}): OsvClient {
  const request = createOsvRequest({
    fetch: options.fetch ?? globalThis.fetch,
    timeoutMs: options.timeoutMs ?? LIMITS.osv.requestMs,
    retries: options.retries ?? 2,
    retryDelay: options.retryDelay ?? osvRetryDelay,
  });
  const batchSize = options.batchSize ?? LIMITS.osv.batchSize;
  const detailConcurrency = options.detailConcurrency ?? 4;
  const maxPages = options.maxPages ?? 10;

  const query: OsvClient["query"] = async (packages, signal) => {
    if (packages.length > LIMITS.osv.queries) {
      throw new OsvAnalysisError(
        "OSV_QUERY_LIMIT_EXCEEDED",
        "The dependency inventory contains too many OSV queries.",
      );
    }
    const idsByKey = await queryAdvisoryIds(
      { request, url: QUERY_BATCH_URL, batchSize, maxPages, signal },
      uniqueQueries(packages),
    );
    const allIds = [
      ...new Set([...idsByKey.values()].flatMap((ids) => [...ids])),
    ].sort();
    const advisories = await fetchAdvisories(
      request,
      allIds,
      detailConcurrency,
      signal,
    );
    return new Map(
      [...idsByKey].map(([key, ids]) => [key, advisoriesFor(ids, advisories)]),
    );
  };

  return Object.freeze({
    query,
    async probe(signal: AbortSignal): Promise<void> {
      await query([PROBE_QUERY], signal);
    },
  });
}
