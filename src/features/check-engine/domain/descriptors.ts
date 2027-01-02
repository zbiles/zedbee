import type { CheckId } from "#src/core/catalog/check-ids.js";
import type {
  ObservationCheckAdapter,
  AttributedCheckAdapter,
  CheckRunContext,
  InspectionContext,
} from "#src/core/checks/contract/adapter.js";
import type { Finding } from "#src/core/findings/types.js";
import { CHECK_METADATA } from "#src/core/checks/contract/metadata.js";
import { inspectManagedCheck } from "#src/core/checks/applicability/inspect-check.js";
import {
  runAnalyzerJob,
  FIX_CHECKS,
} from "#src/features/check-workers/index.js";
import { serializeCheckContext } from "#src/core/checks/contract/serialized-context.js";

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
