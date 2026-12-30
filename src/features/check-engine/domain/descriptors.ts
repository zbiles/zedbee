import type { CheckId } from "../../../core/catalog/check-ids.js";
import type {
  ObservationCheckAdapter,
  AttributedCheckAdapter,
  CheckRunContext,
  InspectionContext,
} from "../../../core/checks/contract/adapter.js";
import type { Finding } from "../../../core/findings/types.js";
import { CHECK_METADATA } from "../../../core/checks/contract/metadata.js";
import { inspectManagedCheck } from "../../../core/checks/applicability/inspect-check.js";
import { runAnalyzerJob } from "../data/runner/run-job.js";
import { serializeCheckContext } from "../../../core/checks/contract/serialized-context.js";
import { FIX_CHECKS } from "../data/runner/protocol.js";

/** The shipped default adapters are always proxies. Direct adapters are narrow
 * engine harnesses and injected dependencies, never a fallback for failed IPC. */
export function createManagedAdapters(
  run: typeof runAnalyzerJob = runAnalyzerJob,
): readonly (ObservationCheckAdapter | AttributedCheckAdapter)[] {
  return Object.freeze(
    (Object.keys(CHECK_METADATA) as CheckId[]).map(
      (id): ObservationCheckAdapter | AttributedCheckAdapter => {
        const base = {
          id,
          inspect: (context: InspectionContext) =>
            inspectManagedCheck(id, context),
          ...(FIX_CHECKS.has(id)
            ? {
                planFixes: (
                  context: CheckRunContext,
                  findings: readonly Finding[],
                ) =>
                  run(
                    {
                      version: 1,
                      checkId: id,
                      operation: "planFixes",
                      context: serializeCheckContext(context),
                      findings,
                    },
                    { signal: context.signal },
                  ),
              }
            : {}),
        };
        if (id === "formatting")
          return Object.freeze({
            ...base,
            id,
            output: "attributed-result",
            check: (context: CheckRunContext) =>
              run(
                {
                  version: 1,
                  checkId: id,
                  operation: "check",
                  context: serializeCheckContext(context),
                },
                { signal: context.signal },
              ),
          });
        return Object.freeze({
          ...base,
          output: "observations",
          collect: (context: CheckRunContext) =>
            run(
              {
                version: 1,
                checkId: id,
                operation: "collect",
                context: serializeCheckContext(context),
              },
              { signal: context.signal },
            ),
        });
      },
    ),
  );
}

export const DEFAULT_CHECK_ADAPTERS = createManagedAdapters();
