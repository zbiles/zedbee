import { DEFAULT_CHECK_ADAPTERS } from "../../dist/features/check-engine/domain/descriptors.js";
import { loadAnalyzerAdapter } from "../../dist/features/check-engine/data/runner/registry.js";
import { createSecretsAdapter } from "../../dist/features/secrets/domain/adapter.js";
import { createVulnerabilitiesAdapter } from "../../dist/features/vulnerabilities/domain/adapter.js";
import type { CheckId } from "../../dist/core/catalog/check-ids.js";

const benchmarkSecrets = createSecretsAdapter({
  lintSource: async ({ source }) => ({
    filePath: source.filePath,
    sourceContent: source.content,
    sourceContentType: "text",
    messages: [],
  }),
  comparisonKey: () => new Uint8Array(32),
});

const benchmarkVulnerabilities = createVulnerabilitiesAdapter({
  parseInventory: async () => [],
  client: {
    query: async () => new Map(),
    probe: async () => undefined,
  },
});

/** Every check's adapter, with fixed answers where a scan would vary. */
export async function loadBenchmarkAdapters(inProcess: boolean) {
  const adapters = inProcess
    ? await Promise.all(
        DEFAULT_CHECK_ADAPTERS.map((adapter) =>
          loadAnalyzerAdapter(adapter.id as CheckId),
        ),
      )
    : DEFAULT_CHECK_ADAPTERS;
  return adapters.map((adapter) =>
    adapter.id === "secrets"
      ? benchmarkSecrets
      : adapter.id === "vulnerabilities"
        ? benchmarkVulnerabilities
        : adapter,
  );
}
