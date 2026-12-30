import { Linter } from "eslint";
import {
  analysisKey,
  analysisStore,
} from "../../src/core/findings/analysis-reuse.js";
import type { Observation } from "../../src/core/findings/types.js";
import { managedConfig } from "../../src/features/managed-eslint/domain/managed-config.js";
import { observationsFromMessages } from "../../src/features/complexity/domain/metric-observations.js";

const metricMessages = Symbol("in-memory complexity traversal");

/** Measure one in-memory source, without a snapshot. */
export async function collectComplexityObservations(
  file: string,
  source: string,
  limit?: number,
): Promise<readonly Observation[]> {
  const store = analysisStore<readonly Linter.LintMessage[]>(metricMessages);
  const key =
    store === undefined
      ? undefined
      : analysisKey([process.cwd(), file, source]);
  let messages = key === undefined ? undefined : store!.get(key);
  if (messages === undefined) {
    const linter = new Linter({ configType: "flat" });
    messages = linter.verify(
      source,
      [...managedConfig({ mode: "complexity", managedIgnores: [] })],
      { filename: file },
    );
    if (key !== undefined)
      store!.set(key, messages, source.length * 4 + messages.length * 1024);
  }
  return observationsFromMessages(file, source, messages, limit);
}
