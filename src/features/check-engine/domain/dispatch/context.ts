import type {
  ResolvedCheckPolicy,
  ResolvedConfig,
} from "../../../../core/configuration/resolved-config.js";
import type { FilePolicyResolver } from "../../../../core/configuration/file-policy.js";
import type {
  InspectionContext,
  CheckRunContext,
} from "../../../../core/checks/contract/adapter.js";
import type { CheckTarget } from "../../../../core/catalog/check-target.js";
import type { SnapshotPair } from "../../../../core/git/snapshot/pair.js";

export type DispatchContext = InspectionContext &
  Pick<CheckRunContext, "snapshots" | "signal"> & {
    readonly policyForFile: FilePolicyResolver;
  };

function withPolicy(
  config: ResolvedConfig,
  checkId: string,
  policy: ResolvedCheckPolicy,
): ResolvedConfig {
  return { ...config, checks: { ...config.checks, [checkId]: policy } };
}

/** What every check may see. Only the scan itself may remove its snapshots. */
export function adapterBaseContext(context: DispatchContext): DispatchContext {
  const snapshots: DispatchContext["snapshots"] & Partial<SnapshotPair> = {
    ...context.snapshots,
  };
  delete snapshots.cleanup;
  return { ...context, snapshots, filePolicyConfig: context.config };
}

/** The context a check decides from, before its targets are known. */
export function inspectionContext(
  context: InspectionContext,
  checkId: string,
  policy: ResolvedCheckPolicy,
): InspectionContext {
  return {
    ...context,
    config: withPolicy(context.config, checkId, policy),
    filePolicyConfig: context.filePolicyConfig ?? context.config,
  };
}

/** The context one check runs one target with. */
export function scopedContext(
  context: DispatchContext,
  checkId: string,
  target: CheckTarget,
  policy: ResolvedCheckPolicy,
): CheckRunContext {
  return {
    ...context,
    config: withPolicy(context.config, checkId, policy),
    target,
    policy,
  };
}
