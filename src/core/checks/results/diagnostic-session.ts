import { usesCompiler } from "#src/core/catalog/check-definitions.js";
import { SOURCE_BEARING_MESSAGES } from "#src/core/catalog/check-definitions.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  type DiagnosticDetail,
  sanitizeDiagnosticDetails,
} from "../contract/diagnostic-details.js";
import type { CheckObservationSet } from "../contract/adapter.js";
import { fingerprintObservation } from "#src/core/findings/attribution/fingerprint.js";
import { LIMITS } from "#src/shared/settings/limits.js";
import {
  WITHHELD_EXPLANATIONS,
  withheldForContext,
} from "./diagnostic-review.js";
import { SOURCE_PLACEHOLDER } from "#src/core/findings/diagnostic-redaction.js";
import type { Finding, Observation } from "#src/core/findings/types.js";
import { namedSubjectKey, namesItsSubject } from "./diagnostic-templates.js";

const sessions = new AsyncLocalStorage<
  Map<string, DiagnosticDetail & { sourceFreeMessage: string }>
>();

export function retainDiagnosticDetails(set: CheckObservationSet): void {
  const store = sessions.getStore();
  if (!store || !SOURCE_BEARING_MESSAGES.has(set.checkId)) return;
  const targets = new Map(
    set.targetObservations.map((observation) => [
      fingerprintObservation(observation),
      observation,
    ]),
  );
  for (const [id, observation] of targets)
    if (store.size < LIMITS.diagnosticDetails.entries)
      store.set(id, {
        ...(observation.message.includes(SOURCE_PLACEHOLDER) ||
        WITHHELD_EXPLANATIONS[observation.rule] !== undefined
          ? withheldForContext(observation)
          : { findingId: id, message: observation.message }),
        sourceFreeMessage: observation.message,
      });
  for (const detail of sanitizeDiagnosticDetails(set.diagnosticDetails ?? [])) {
    const observation = targets.get(detail.findingId);
    if (observation && store.has(detail.findingId))
      store.set(detail.findingId, {
        ...detail,
        sourceFreeMessage: observation.message,
      });
  }
}

export function withDiagnosticDetailSession<T>(
  callback: () => Promise<T>,
): Promise<T> {
  return sessions.run(new Map(), async () => {
    try {
      return await callback();
    } finally {
      sessions.getStore()?.clear();
    }
  });
}

export function applyDiagnosticDetails<
  T extends {
    checks: readonly { findings: readonly Finding[] }[];
    summary: { findings: readonly Finding[] };
  },
>(report: T, policy: "contextual" | "source-free"): T {
  const store = sessions.getStore();
  const render = (finding: Finding): Finding => {
    if (!SOURCE_BEARING_MESSAGES.has(finding.check)) return finding;
    const detail = store?.get(finding.id);
    // Project ESLint never registers in this managed-only store.
    if (!detail) return finding;
    if (policy === "source-free")
      return {
        ...finding,
        message: detail.sourceFreeMessage,
        ...(detail.sourceFreeMessage.includes(SOURCE_PLACEHOLDER)
          ? {
              messageRedaction: {
                redacted: true as const,
                reasons: ["source-free-policy" as const],
              },
            }
          : {}),
      };
    return {
      ...finding,
      message: detail.message,
      ...(detail.redaction ? { messageRedaction: detail.redaction } : {}),
    };
  };
  return {
    ...report,
    checks: report.checks.map((c) => ({
      ...c,
      findings: c.findings.map(render),
    })),
    summary: {
      ...report.summary,
      findings: report.summary.findings.map(render),
    },
  };
}

export const hasDiagnosticDetailSession = () =>
  sessions.getStore() !== undefined;

export function needsContextualDiagnosticDetails(
  set: CheckObservationSet,
  allowPaired = true,
): boolean {
  const needsDetail = (o: Observation) =>
    namesItsSubject(o.rule) || o.message.includes(SOURCE_PLACEHOLDER);
  if (!set.targetObservations.some(needsDetail)) return false;
  const pairsByIdentity = set.targetObservations.every(({ rule }) =>
    namesItsSubject(rule),
  );
  if (!allowPaired || !(pairsByIdentity || usesCompiler(set.checkId)))
    return true;
  const key = (o: Observation): string | undefined => {
    if (pairsByIdentity) return namedSubjectKey(o);
    return o.comparisonIdentity === undefined
      ? undefined
      : JSON.stringify([o.check, o.rule, o.comparisonIdentity]);
  };
  const counts = (items: readonly Observation[]) => {
    const result = new Map<string, number>();
    for (const item of items) {
      const identity = key(item);
      if (identity !== undefined)
        result.set(identity, (result.get(identity) ?? 0) + 1);
    }
    return result;
  };
  const baseline = counts(set.baselineObservations);
  const target = counts(set.targetObservations);
  return set.targetObservations.some((o) => {
    if (!needsDetail(o)) return false;
    const identity = key(o);
    return (
      identity === undefined ||
      (target.get(identity) ?? 0) > (baseline.get(identity) ?? 0)
    );
  });
}
