import { defined } from "#src/shared/defined.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import { chunks, settleBatch } from "./batches.js";
import { OsvAnalysisError } from "./errors.js";
import { batchResponseSchema, type ParsedBatchResponse } from "./schemas.js";
import type { OsvRequest } from "./transport.js";
import type { OsvPackageQuery } from "#src/features/vulnerabilities/contract/osv/types.js";

type QueryResult = ParsedBatchResponse["results"][number];

interface QueryEntry {
  readonly query: OsvPackageQuery;
  readonly key: string;
  readonly pageToken?: string;
  readonly pages: number;
  readonly seenTokens: ReadonlySet<string>;
}

interface AdvisoryIdQuery {
  readonly request: OsvRequest;
  readonly url: string;
  readonly batchSize: number;
  readonly maxPages: number;
  readonly signal: AbortSignal;
}

async function queryBatch(
  { request, url, signal }: AdvisoryIdQuery,
  entries: readonly QueryEntry[],
): Promise<readonly QueryResult[]> {
  const raw = await request(
    url,
    {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        queries: entries.map(({ query, pageToken }) => ({
          package: { name: query.name, ecosystem: query.ecosystem },
          version: query.version,
          ...defined({ page_token: pageToken }),
        })),
      }),
    },
    signal,
  );
  const parsed = batchResponseSchema.safeParse(raw);
  if (!parsed.success || parsed.data.results.length !== entries.length) {
    throw new OsvAnalysisError(
      "OSV_RESPONSE_INVALID",
      "OSV returned an invalid batch response.",
    );
  }
  return parsed.data.results;
}

/** The entry's next page, or undefined when this result was its last. */
function nextPage(
  entry: QueryEntry,
  token: string | undefined,
  maxPages: number,
): QueryEntry | undefined {
  if (token === undefined) return undefined;
  if (entry.seenTokens.has(token) || entry.pages >= maxPages) {
    throw new OsvAnalysisError(
      "OSV_PAGINATION_INVALID",
      "OSV returned invalid or excessive pagination data.",
    );
  }
  return {
    ...entry,
    pageToken: token,
    pages: entry.pages + 1,
    seenTokens: new Set([...entry.seenTokens, token]),
  };
}

/** Advisory ids affecting each query, following every result page. */
export async function queryAdvisoryIds(
  options: AdvisoryIdQuery,
  queries: ReadonlyMap<string, OsvPackageQuery>,
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
  const idsByKey = new Map<string, Set<string>>(
    [...queries.keys()].map((key) => [key, new Set()]),
  );
  let pending: QueryEntry[] = [...queries].map(([key, query]) => ({
    key,
    query,
    pages: 1,
    seenTokens: new Set(),
  }));
  while (pending.length > 0) {
    const next: QueryEntry[] = [];
    const record = (entry: QueryEntry, result: QueryResult): void => {
      for (const { id } of result.vulns ?? []) idsByKey.get(entry.key)?.add(id);
      const page = nextPage(entry, result.next_page_token, options.maxPages);
      if (page !== undefined) next.push(page);
    };
    const batches = chunks(pending, options.batchSize);
    for (const group of chunks(batches, LIMITS.osv.batchConcurrency)) {
      const results = await settleBatch(group, (batch) =>
        queryBatch(options, batch),
      );
      group.forEach((batch, batchIndex) =>
        batch.forEach((entry, index) =>
          record(entry, results[batchIndex]![index]!),
        ),
      );
    }
    pending = next;
  }
  return idsByKey;
}
